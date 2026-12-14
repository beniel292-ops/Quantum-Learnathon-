// Owns the current source (mock or live), switches between them, and offers the
// two user commands: run a circuit, edit the twin (optimistically).
import type { CircuitTemplate, TwinEdit } from '../protocol/types';
import type { SceneStore } from '../store/store';
import { LiveSource } from './live';
import { MockSource } from './mock';
import type { Source } from './source';

export interface NetConfig {
  wsUrl: string;
  fixtureUrl: string;
  speed: number;
  autoEdit: boolean;
}

/** Parameters each circuit button sends with cmd.run (Q8). */
export const RUN_PARAMS: Record<CircuitTemplate, Record<string, unknown>> = {
  ghz: { n: 5, shape: 'star' },
  qft: { n: 5 },
  qaoa: { n: 5, p: 1 },
  bv: { n: 5 },
  optimal: {},
};

export class NetManager {
  source: Source;
  mock?: MockSource;
  /** Commands to send after the next frame has rendered (optimistic edits show first). */
  private afterRender: Array<() => void> = [];

  constructor(private store: SceneStore, private cfg: NetConfig, mode: 'mock' | 'live') {
    this.source = this.make(mode);
  }

  private make(mode: 'mock' | 'live'): Source {
    const sink = (ev: Parameters<SceneStore['apply']>[0]) => this.store.apply(ev);
    if (mode === 'live') {
      this.mock = undefined;
      return new LiveSource(this.cfg.wsUrl, sink, this.store);
    }
    this.mock = new MockSource(sink, this.store, { fixtureUrl: this.cfg.fixtureUrl, speed: this.cfg.speed, autoEdit: this.cfg.autoEdit });
    return this.mock;
  }

  get mode(): 'mock' | 'live' {
    return this.source.kind;
  }

  start(): void {
    this.source.start();
  }

  switchTo(mode: 'mock' | 'live'): void {
    if (mode === this.source.kind) return;
    this.source.stop();
    this.store.reset();
    this.source = this.make(mode);
    this.source.start();
  }

  /** Called once per frame, before rendering. */
  update(now: number): void {
    this.source.update(now);
    this.store.tick();
  }

  /** Called once per frame, after rendering. */
  flushAfterRender(): void {
    if (this.afterRender.length === 0) return;
    const jobs = this.afterRender;
    this.afterRender = [];
    for (const j of jobs) j();
  }

  run(template: CircuitTemplate): void {
    const seq = this.source.send('cmd.run', { template, params: RUN_PARAMS[template] });
    if (seq < 0) this.store.setMessage('Not connected: the run was not sent.', 'error');
  }

  /**
   * Optimistic twin edit: the store changes now, so the link changes on the next
   * frame; cmd.twin_edit is sent right after that frame renders. If it cannot be
   * sent, the edit is rolled back.
   */
  edit(edit: TwinEdit): void {
    const tmpSeq = -(++this.localSeq);
    this.store.localEdit(edit, tmpSeq);
    this.onEdit?.(edit);
    this.afterRender.push(() => {
      const base = this.store.twin?.version ?? 0;
      const seq = this.source.send('cmd.twin_edit', { base_version: base, op: edit.op, target: edit.target, ...(edit.value !== undefined ? { value: edit.value } : {}) });
      if (seq < 0) this.store.dropPending(tmpSeq, 'not connected to the backend.');
      else this.store.rebindPending(tmpSeq, seq, base);
    });
  }

  private localSeq = 0;
  /** Hook for the performance harness (time of the user's edit). */
  onEdit?: (edit: TwinEdit) => void;
}
