import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SceneStore } from '../src/store/store';
import { parseMessage } from '../src/protocol/parse';
import type { InEvent } from '../src/protocol/types';
import { findLink, largestComponent } from '../src/store/twin';

const TWIN = {
  twin_id: 'h7',
  version: 12,
  qubits: [[0, 0], [1, 0], [2, 0], [1, 1], [0, 2], [1, 2], [2, 2]].map((pos, id) => ({ id, pos })),
  links: [[0, 1], [1, 2], [1, 3], [3, 5], [4, 5], [5, 6]].map(([a, b]) => ({ a, b, cx_err: 0.01, up: true })),
};

function ev(seq: number, type: string, payload: Record<string, unknown> = {}, run_id?: string, ts = seq * 10): InEvent {
  const e = parseMessage({ v: 1, seq, type, ts, run_id, payload });
  if (!e) throw new Error('parse failed');
  return e;
}

let clock = 0;
function helloStore(): SceneStore {
  const s = new SceneStore();
  clock = 0;
  s.now = () => clock;
  s.apply(ev(1, 'hello', { twin: TWIN, last_seq: 0 }));
  return s;
}

describe('apply(event): ordering', () => {
  it('applies events in seq order even when they arrive out of order', () => {
    const s = helloStore();
    s.apply(ev(3, 'route.progress', { candidates: [{ path: [[1, 3]], cost: 3 }] }, 'r-1'));
    expect(s.lastSeq).toBe(1);
    expect(s.buffered).toBe(1);
    expect(s.run).toBeUndefined();
    s.apply(ev(2, 'run.started', { template: 'ghz', params: { n: 5 } }, 'r-1'));
    expect(s.lastSeq).toBe(3);
    expect(s.buffered).toBe(0);
    expect(s.run?.template).toBe('ghz');
    expect(s.run?.candidates).toHaveLength(1);
  });

  it('skips a gap after the timeout and asks for a resume', () => {
    const s = helloStore();
    s.apply(ev(5, 'explain.done', { sentences: ['a'] }));
    s.tick();
    expect(s.lastSeq).toBe(1);
    clock = 2000;
    s.tick();
    expect(s.lastSeq).toBe(5);
    expect(s.skipped).toBe(3);
    expect(s.needResume).toBe(true);
    expect(s.explanation).toEqual(['a']);
  });
});

describe('apply(event): duplicate seq', () => {
  it('drops an event whose seq was already applied', () => {
    const s = helloStore();
    s.apply(ev(2, 'run.started', { template: 'ghz' }, 'r-1'));
    s.apply(ev(3, 'explain.done', { sentences: ['first'] }, 'r-1'));
    s.apply(ev(3, 'explain.done', { sentences: ['duplicate'] }, 'r-1'));
    s.apply(ev(2, 'run.started', { template: 'qft' }, 'r-9'));
    expect(s.explanation).toEqual(['first']);
    expect(s.run?.template).toBe('ghz');
    expect(s.duplicates).toBe(2);
  });

  it('drops a duplicate that is still waiting in the buffer', () => {
    const s = helloStore();
    s.apply(ev(4, 'explain.done', { sentences: ['x'] }));
    s.apply(ev(4, 'explain.done', { sentences: ['y'] }));
    expect(s.duplicates).toBe(1);
  });
});

describe('apply(event): resume after reconnect', () => {
  it('keeps its last seq, asks to resume, and ignores replayed events', () => {
    const s = helloStore();
    s.apply(ev(2, 'run.started', { template: 'ghz' }, 'r-1'));
    s.apply(ev(3, 'route.progress', { candidates: [] }, 'r-1'));
    // Connection drops; the server carried on to seq 6 and now says hello again as seq 7.
    s.apply(ev(7, 'hello', { twin: TWIN, last_seq: 6 }));
    expect(s.needResume).toBe(true);
    expect(s.lastSeq).toBe(3);
    // The server replays everything after 3 (and one before it: a duplicate).
    s.apply(ev(3, 'route.progress', { candidates: [] }, 'r-1'));
    s.apply(ev(4, 'route.done', { router: 'certified', cost: 2 }, 'r-1'));
    s.apply(ev(5, 'baseline.done', { router: 'lightsabre', cost: 3 }, 'r-1'));
    s.apply(ev(6, 'explain.done', { sentences: ['done'] }, 'r-1'));
    expect(s.lastSeq).toBe(7); // the hello's own slot is consumed too
    expect(s.run?.ours.swaps).toBe(2);
    expect(s.run?.baseline.swaps).toBe(3);
    expect(s.duplicates).toBe(1);
    s.apply(ev(8, 'status', { mode: 'proven_only', active: true }));
    expect(s.provenOnly).toBe(true);
  });

  it('treats a hello with a lower last_seq as a restarted server', () => {
    const s = helloStore();
    s.apply(ev(2, 'run.started', { template: 'ghz' }, 'r-1'));
    s.apply(ev(3, 'route.done', { cost: 1 }, 'r-1'));
    s.apply(ev(1, 'hello', { twin: TWIN, last_seq: 0 }));
    expect(s.lastSeq).toBe(1);
    expect(s.run).toBeUndefined();
    s.apply(ev(2, 'run.started', { template: 'qft' }, 'r-2'));
    expect(s.run?.template).toBe('qft');
  });
});

describe('optimistic edits and rollback', () => {
  it('shows a local cut at once, and confirms it on twin.updated', () => {
    const s = helloStore();
    s.localEdit({ op: 'cut_link', target: { a: 0, b: 1 } }, 101);
    expect(findLink(s.view!, 0, 1)?.up).toBe(false);
    expect(findLink(s.twin!, 0, 1)?.up).toBe(true);
    s.apply(ev(2, 'twin.updated', { version: 13, edit: { op: 'cut_link', target: { a: 1, b: 0 } } }));
    expect(s.pending).toHaveLength(0);
    expect(s.twin?.version).toBe(13);
    expect(findLink(s.twin!, 0, 1)?.up).toBe(false);
    expect(findLink(s.view!, 0, 1)?.up).toBe(false);
  });

  it('rolls back the rejected edit on error, by command seq', () => {
    const s = helloStore();
    s.localEdit({ op: 'cut_link', target: { a: 0, b: 1 } }, 101);
    s.localEdit({ op: 'set_link_err', target: { a: 4, b: 5 }, value: 0.2 }, 102);
    s.apply(ev(2, 'error', { code: 'stale_version', message: 'base_version 11 is old', command: { seq: 101, type: 'cmd.twin_edit' } }));
    expect(s.pending.map((p) => p.cmdSeq)).toEqual([102]);
    expect(findLink(s.view!, 0, 1)?.up).toBe(true);
    expect(findLink(s.view!, 4, 5)?.cx_err).toBe(0.2);
    expect(s.message?.kind).toBe('error');
    expect(s.message?.text).toContain('base_version 11 is old');
  });

  it('rolls back by matching the edit when the error has no command seq', () => {
    const s = helloStore();
    s.localEdit({ op: 'cut_link', target: { a: 0, b: 1 } }, 101);
    s.localEdit({ op: 'cut_link', target: { a: 5, b: 6 } }, 102);
    s.apply(ev(2, 'error', { message: 'no', command: { type: 'cmd.twin_edit', payload: { op: 'cut_link', target: { a: 5, b: 6 }, base_version: 12 } } }));
    expect(findLink(s.view!, 5, 6)?.up).toBe(true);
    expect(findLink(s.view!, 0, 1)?.up).toBe(false);
  });

  it('does not roll back an edit when a cmd.run is rejected', () => {
    const s = helloStore();
    s.localEdit({ op: 'cut_link', target: { a: 0, b: 1 } }, 101);
    s.apply(ev(2, 'error', { message: 'unknown template', command: { seq: 99, type: 'cmd.run' } }));
    expect(s.pending).toHaveLength(1);
  });
});

describe('no route possible', () => {
  it('explains when a cut leaves no 5-qubit group (cut 1-3)', () => {
    const s = helloStore();
    s.apply(ev(2, 'run.started', { template: 'ghz', params: { n: 5 } }, 'r-1'));
    expect(s.noRouteReason()).toBeUndefined();
    s.localEdit({ op: 'cut_link', target: { a: 1, b: 3 } }, 5);
    expect(largestComponent(s.view!)).toBe(4);
    expect(s.noRouteReason()).toMatch(/largest connected group has 4 qubits/);
  });

  it('still routes after cutting 0-1 (6 qubits stay connected)', () => {
    const s = helloStore();
    s.apply(ev(2, 'run.started', { template: 'ghz', params: { n: 5 } }, 'r-1'));
    s.localEdit({ op: 'cut_link', target: { a: 0, b: 1 } }, 5);
    expect(s.noRouteReason()).toBeUndefined();
  });
});

describe('parsing never crashes', () => {
  it('handles garbage, missing fields and unknown types', () => {
    expect(parseMessage('not json')).toBeUndefined();
    expect(parseMessage({ seq: 1 })).toBeUndefined();
    const u = parseMessage({ v: 1, seq: 2, type: 'lod.plan', payload: { x: 1 } });
    expect(u?.type).toBe('unknown');
    const r = parseMessage({ type: 'route.done', payload: { cost: 'three', guarantee: 5 } });
    expect(r?.type).toBe('route.done');
    if (r?.type === 'route.done') {
      expect(r.result.cost).toBeUndefined();
      expect(r.result.guarantee).toBeUndefined();
    }
    const s = helloStore();
    s.apply(u!);
    s.apply(r!);
    expect(s.run?.ours.swaps).toBeUndefined();
  });
});

describe('placeholder fixture replays cleanly', () => {
  it('applies every line of run_ghz5_cut.jsonl in order', () => {
    const text = readFileSync(join(__dirname, '..', 'public', 'fixtures', 'run_ghz5_cut.jsonl'), 'utf8');
    const s = new SceneStore();
    for (const line of text.split('\n').filter(Boolean)) s.apply(parseMessage(line)!);
    expect(s.duplicates).toBe(0);
    expect(s.buffered).toBe(0);
    expect(findLink(s.twin!, 0, 1)?.up).toBe(false);
    expect(s.reroute?.done).toBe(true);
    expect(s.reroute?.beforeOurs).toBe(1);
    expect(s.reroute?.afterOurs).toBe(2);
    expect(s.reroute?.ms).toBe(1200);
    expect(s.run?.ours.guarantee).toEqual({ mode: 'calibrated', delta: 0.05 });
  });
});
