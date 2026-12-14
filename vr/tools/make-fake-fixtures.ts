// Writes PLACEHOLDER fixtures to public/fixtures. Every number in them is FAKE:
// made up by the VR app to exercise the views, not produced by any router,
// simulator or IBM calibration. Replace them with Beni's real files when they arrive
// (same file names), and do not delete this note.
//
//   npm run fixtures
//
// Chip: H-shaped tree, links 0-1, 1-2, 1-3, 3-5, 4-5, 5-6.
//   run_ghz5_cut.jsonl   : GHZ-5 run, then link 0-1 is cut and the circuit re-routes.
//   run_ghz5_cut13.jsonl : GHZ-5 run, then link 1-3 is cut: no connected group of 5
//                          qubits remains, so the re-route reports no route.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'fixtures');
mkdirSync(out, { recursive: true });

const FAKE_NOTE = 'FAKE placeholder data written by the VR app for testing views. Not results.';

const LINKS: Array<[number, number]> = [[0, 1], [1, 2], [1, 3], [3, 5], [4, 5], [5, 6]];
const POS: Array<[number, number]> = [[0, 0], [1, 0], [2, 0], [1, 1], [0, 2], [1, 2], [2, 2]];
const CX_ERR = [0.0081, 0.0112, 0.0069, 0.0154, 0.0095, 0.0213];

const twin = {
  _fake: true,
  _note: FAKE_NOTE,
  twin_id: 'h7',
  version: 12,
  base_snapshot: 'FAKE placeholder (H-shaped 7-qubit layout), not IBM calibration data',
  qubits: POS.map((pos, id) => ({ id, pos, t1_us: [110.2, 95.4, 121.8, 88.1, 102.5, 97.3, 115.0][id], readout_err: [0.021, 0.018, 0.026, 0.031, 0.017, 0.022, 0.019][id] })),
  links: LINKS.map(([a, b], i) => ({ a, b, cx_err: CX_ERR[i], cx_ns: [300, 320, 280, 340, 300, 310][i], up: true })),
};
writeFileSync(join(out, 'twin_h7.json'), JSON.stringify(twin, null, 2) + '\n');

let seed = 42;
const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];

function candidates(up: Array<[number, number]>, batch: number, total: number, best: number): Array<{ path: Array<[number, number]>; cost: number }> {
  const n = Math.min(20, 6 + Math.floor(rand() * 8));
  const list = [];
  for (let i = 0; i < n; i++) {
    const len = 2 + Math.floor(rand() * 3);
    const path: Array<[number, number]> = [];
    for (let k = 0; k < len; k++) {
      const l = pick(up);
      if (!path.some((p) => p[0] === l[0] && p[1] === l[1])) path.push(l);
    }
    const spread = Math.max(0, Math.round((1 - batch / total) * 4));
    list.push({ path, cost: best + Math.floor(rand() * (spread + 1)) });
  }
  return list.sort((x, y) => x.cost - y.cost);
}

interface Ev { type: string; ts: number; run_id?: string; payload: Record<string, unknown> }

function firstRun(): Ev[] {
  const ev: Ev[] = [];
  ev.push({ type: 'hello', ts: 0, payload: { protocol: 1, twin, last_seq: 0, _note: FAKE_NOTE } });
  ev.push({ type: 'run.started', ts: 500, run_id: 'r-0001', payload: { template: 'ghz', params: { n: 5, shape: 'star' }, routers: ['certified', 'lightsabre'] } });
  const batches = 13;
  for (let b = 0; b < batches; b++) {
    ev.push({ type: 'route.progress', ts: 600 + b * 100, run_id: 'r-0001', payload: { candidates: candidates(LINKS, b, batches, 1), nodes: 180 + b * 140, best: b < 4 ? null : 1 } });
  }
  ev.push({ type: 'route.done', ts: 1900, run_id: 'r-0001', payload: { router: 'certified', cost: 1, swaps: [[1, 3]], path: [[0, 1], [1, 2], [1, 3], [3, 5]], cx: 7, depth: 6, proven_lower_bound: 1, guarantee: { mode: 'calibrated', delta: 0.05 }, elapsed_ms: 1400 } });
  ev.push({ type: 'baseline.done', ts: 1950, run_id: 'r-0001', payload: { router: 'lightsabre', cost: 2, swaps: [[1, 3], [3, 5]], path: [[0, 1], [1, 2], [1, 3], [3, 5]], cx: 10, depth: 9 } });
  ev.push({ type: 'sim.done', ts: 2300, run_id: 'r-0001', payload: { router: 'certified', fidelity: 0.912, success_est: 0.874 } });
  ev.push({ type: 'sim.done', ts: 2320, run_id: 'r-0001', payload: { router: 'lightsabre', fidelity: 0.861, success_est: 0.812 } });
  ev.push({ type: 'verify.done', ts: 2400, run_id: 'r-0001', payload: { router: 'certified', equivalent: true } });
  ev.push({ type: 'verify.done', ts: 2410, run_id: 'r-0001', payload: { router: 'lightsabre', equivalent: true } });
  ev.push({ type: 'explain.done', ts: 2700, run_id: 'r-0001', payload: { sentences: [
    'FAKE: Qubit 1 is the star centre because it already touches three of the five qubits.',
    'FAKE: One swap on link 1-3 brings qubit 5 next to the centre.',
    'FAKE: Link 1-3 has the lowest error of the candidate links.',
  ] } });
  return ev;
}

function cutRun(cut: [number, number]): Ev[] {
  const ev = firstRun();
  const up = LINKS.filter((l) => !(l[0] === cut[0] && l[1] === cut[1]));
  ev.push({ type: 'twin.updated', ts: 9000, payload: { version: 13, edit: { op: 'cut_link', target: { a: cut[0], b: cut[1] } } } });
  ev.push({ type: 'status', ts: 9030, payload: { mode: 'proven_only', active: true } });
  ev.push({ type: 'run.started', ts: 9100, run_id: 'r-0002', payload: { template: 'ghz', params: { n: 5, shape: 'star' }, routers: ['certified', 'lightsabre'], reason: 'twin_edit' } });
  const feasible = !(cut[0] === 1 && cut[1] === 3) && !(cut[0] === 3 && cut[1] === 5);
  if (!feasible) {
    ev.push({ type: 'route.done', ts: 9300, run_id: 'r-0002', payload: { router: 'certified', feasible: false, reason: 'FAKE: largest connected group has 4 qubits, GHZ-5 needs 5' } });
    ev.push({ type: 'baseline.done', ts: 9320, run_id: 'r-0002', payload: { router: 'lightsabre', feasible: false } });
    ev.push({ type: 'explain.done', ts: 9500, run_id: 'r-0002', payload: { sentences: ['FAKE: Cutting link 1-3 splits the chip into groups of 3 and 4 qubits.', 'FAKE: A 5-qubit circuit cannot be placed until the link is restored.'] } });
    ev.push({ type: 'status', ts: 9600, payload: { mode: 'proven_only', active: false } });
    return ev;
  }
  const batches = 10;
  for (let b = 0; b < batches; b++) {
    ev.push({ type: 'route.progress', ts: 9200 + b * 100, run_id: 'r-0002', payload: { candidates: candidates(up, b, batches, 2), nodes: 120 + b * 110, best: b < 3 ? null : 2 } });
  }
  ev.push({ type: 'route.done', ts: 10300, run_id: 'r-0002', payload: { router: 'certified', cost: 2, swaps: [[3, 5], [5, 6]], path: [[1, 3], [3, 5], [4, 5], [5, 6]], cx: 10, depth: 8, proven_lower_bound: 2, guarantee: { mode: 'calibrated', delta: 0.05 }, elapsed_ms: 1200 } });
  ev.push({ type: 'baseline.done', ts: 10350, run_id: 'r-0002', payload: { router: 'lightsabre', cost: 3, swaps: [[1, 3], [3, 5], [5, 6]], path: [[1, 2], [1, 3], [3, 5], [4, 5]], cx: 13, depth: 11 } });
  ev.push({ type: 'sim.done', ts: 10600, run_id: 'r-0002', payload: { router: 'certified', fidelity: 0.884, success_est: 0.842 } });
  ev.push({ type: 'sim.done', ts: 10620, run_id: 'r-0002', payload: { router: 'lightsabre', fidelity: 0.823, success_est: 0.771 } });
  ev.push({ type: 'verify.done', ts: 10700, run_id: 'r-0002', payload: { router: 'certified', equivalent: true } });
  ev.push({ type: 'verify.done', ts: 10710, run_id: 'r-0002', payload: { router: 'lightsabre', equivalent: true } });
  ev.push({ type: 'explain.done', ts: 11000, run_id: 'r-0002', payload: { sentences: [
    'FAKE: With link 0-1 cut, qubit 0 is isolated, so the circuit moves to qubits 1 to 6.',
    'FAKE: Qubit 5 becomes the centre; swaps on links 3-5 and 5-6 complete the star.',
    'FAKE: The re-route started from the previous search, so it finished quickly.',
  ] } });
  ev.push({ type: 'status', ts: 11100, payload: { mode: 'proven_only', active: false } });
  return ev;
}

function write(name: string, ev: Ev[]): void {
  const lines = ev.map((e, i) => JSON.stringify({ v: 1, seq: i + 1, type: e.type, ts: e.ts, ...(e.run_id ? { run_id: e.run_id } : {}), payload: e.payload }));
  writeFileSync(join(out, name), lines.join('\n') + '\n');
  console.log(`wrote ${name}: ${lines.length} events`);
}

write('run_ghz5_cut.jsonl', cutRun([0, 1]));
seed = 42;
write('run_ghz5_cut13.jsonl', cutRun([1, 3]));
writeFileSync(join(out, 'README.md'), `# Fixtures\n\n**${FAKE_NOTE}**\n\nGenerated by \`npm run fixtures\` (tools/make-fake-fixtures.ts). Replace with Beni's real\n\`twin_h7.json\` and \`run_ghz5_cut.jsonl\` when they arrive; keep the same file names.\n`);
