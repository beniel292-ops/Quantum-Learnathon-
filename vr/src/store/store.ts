// The one scene state store. Every incoming event goes through apply(event), which
// applies events in seq order: duplicates (seq already applied) are dropped, events
// that arrive early wait in a buffer until the gap is filled (or skipped after a
// timeout). Views only read from the store; each part has a revision counter that
// views compare once per frame, so nothing is allocated in the render loop.
import type { Candidate, InEvent, LinkPair, RouterResult, Twin, TwinEdit } from '../protocol/types';
import { sameEdit } from '../protocol/parse';
import { applyEdit, largestComponent } from './twin';

export type ConnState = 'mock' | 'connecting' | 'live' | 'reconnecting' | 'offline';

export interface Score {
  swaps?: number;
  cx?: number;
  depth?: number;
  success?: number;
  fidelity?: number;
  equivalent?: boolean;
  cost?: number;
  lowerBound?: number;
  guarantee?: { mode?: string; delta?: number };
  elapsedMs?: number;
  feasible?: boolean;
  reason?: string;
}

export interface RunView {
  runId?: string;
  template?: string;
  params: Record<string, unknown>;
  prompt?: string;
  startedTs: number;
  candidates: Candidate[];
  progressCount: number;
  nodes?: number;
  best?: number;
  ours: Score;
  baseline: Score;
  winner?: LinkPair[];
  swapLinks?: LinkPair[];
  done: boolean;
  baselineDone: boolean;
}

export interface Reroute {
  edit: TwinEdit;
  editTs: number;
  beforeOurs?: number;
  beforeBaseline?: number;
  afterOurs?: number;
  afterBaseline?: number;
  ms?: number;
  runId?: string;
  done: boolean;
}

export interface PendingEdit {
  edit: TwinEdit;
  cmdSeq: number;
  baseVersion: number;
  at: number;
}

export interface StoreMessage {
  text: string;
  kind: 'info' | 'error';
  at: number;
}

/** Agent loop stages (handbook section 1), derived from event types: see CONTRACT_QUESTIONS Q11. */
export const STAGES = ['Plan', 'Generate', 'Simulate', 'Analyze', 'Refine'] as const;
export function stageFor(type: InEvent['type']): number {
  switch (type) {
    case 'run.started':
      return 0;
    case 'route.progress':
      return 1;
    case 'route.done':
    case 'baseline.done':
      return 2;
    case 'sim.done':
    case 'verify.done':
    case 'explain.done':
      return 3;
    case 'twin.updated':
      return 4;
    default:
      return -1;
  }
}

/** Qubits a circuit needs, from the run params (Q8) or the button defaults. */
export function qubitsNeeded(template: string | undefined, params: Record<string, unknown>): number | undefined {
  for (const k of ['n', 'qubits', 'num_qubits', 'n_qubits']) {
    const v = params[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  if (template === 'ghz') return 5;
  return undefined;
}

export interface Revs {
  twin: number;
  run: number;
  progress: number;
  score: number;
  explain: number;
  status: number;
  stage: number;
  message: number;
  conn: number;
}

function toScore(r: RouterResult): Score {
  return {
    swaps: r.swaps ?? r.cost, // Q6: cost is a SWAP count when "swaps" is absent
    cx: r.cx,
    depth: r.depth,
    cost: r.cost,
    lowerBound: r.lowerBound,
    guarantee: r.guarantee,
    elapsedMs: r.elapsedMs,
    feasible: r.feasible,
    reason: r.reason,
  };
}

function isBaselineRouter(router: string | undefined): boolean {
  if (!router) return false;
  const r = router.toLowerCase();
  return r.includes('sabre') || r.includes('baseline') || r.includes('qiskit');
}

export class SceneStore {
  lastSeq = 0;
  appliedCount = 0;
  duplicates = 0;
  skipped = 0;
  gapTimeoutMs = 1500;
  /** Injectable clock (ms). */
  now: () => number = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  twin?: Twin;
  /** Twin with pending local edits applied on top (what views draw). */
  view?: Twin;
  pending: PendingEdit[] = [];
  run?: RunView;
  reroute?: Reroute;
  explanation: string[] = [];
  modes: Record<string, boolean> = {};
  stage = -1;
  conn: ConnState = 'offline';
  message?: StoreMessage;
  needResume = false;
  protocol?: number;
  readonly rev: Revs = { twin: 0, run: 0, progress: 0, score: 0, explain: 0, status: 0, stage: 0, message: 0, conn: 0 };

  private buffer = new Map<number, InEvent | null>();
  private bufferSince = 0;

  // ---------- ordering ----------

  /** The single entry point for incoming events. Applies them in seq order. */
  apply(ev: InEvent): void {
    if (ev.type === 'ping' || ev.type === 'pong') return;
    if (ev.type === 'hello') {
      this.applyHello(ev);
      this.drain();
      return;
    }
    if (!Number.isFinite(ev.seq)) {
      this.applyOne(ev); // unsequenced: apply now
      return;
    }
    if (ev.seq <= this.lastSeq || this.buffer.has(ev.seq)) {
      this.duplicates++;
      return;
    }
    if (ev.seq === this.lastSeq + 1) {
      this.lastSeq = ev.seq;
      this.applyOne(ev);
      this.drain();
      return;
    }
    if (this.buffer.size === 0) this.bufferSince = this.now();
    this.buffer.set(ev.seq, ev);
  }

  /** Call once per frame: skips a gap that has waited longer than gapTimeoutMs. */
  tick(): void {
    if (this.buffer.size === 0) return;
    if (this.now() - this.bufferSince < this.gapTimeoutMs) return;
    let min = Infinity;
    for (const k of this.buffer.keys()) if (k < min) min = k;
    this.skipped += min - this.lastSeq - 1;
    this.lastSeq = min - 1;
    this.needResume = true;
    this.drain();
  }

  get buffered(): number {
    return this.buffer.size;
  }

  private drain(): void {
    while (this.buffer.has(this.lastSeq + 1)) {
      const ev = this.buffer.get(this.lastSeq + 1)!;
      this.buffer.delete(this.lastSeq + 1);
      this.lastSeq++;
      if (ev) this.applyOne(ev);
    }
    if (this.buffer.size > 0) this.bufferSince = this.now();
  }

  private applyHello(ev: Extract<InEvent, { type: 'hello' }>): void {
    const fresh = this.lastSeq === 0 && this.appliedCount === 0;
    const restarted = ev.lastSeq !== undefined && ev.lastSeq < this.lastSeq;
    this.protocol = ev.protocol;
    if (fresh || restarted || !Number.isFinite(ev.seq)) {
      // A new stream: continue from the hello's seq.
      this.lastSeq = Number.isFinite(ev.seq) ? ev.seq : ev.lastSeq ?? 0;
      this.buffer.clear();
      this.needResume = false;
      if (restarted) {
        this.pending = [];
        this.run = undefined;
        this.reroute = undefined;
        this.rev.run++;
        this.rev.score++;
      }
    } else {
      // Reconnected to the same stream: the hello takes its own seq slot, and we
      // ask for anything after our last seq.
      if (ev.seq > this.lastSeq) this.buffer.set(ev.seq, null);
      this.needResume = (ev.lastSeq ?? 0) > this.lastSeq;
    }
    if (ev.twin) {
      this.twin = ev.twin;
      this.recomputeView();
    }
    this.appliedCount++;
  }

  // ---------- state transitions ----------

  private applyOne(ev: InEvent): void {
    this.appliedCount++;
    const st = stageFor(ev.type);
    if (st >= 0 && st !== this.stage) {
      this.stage = st;
      this.rev.stage++;
    }
    switch (ev.type) {
      case 'twin.updated':
        this.onTwinUpdated(ev);
        break;
      case 'run.started':
        this.onRunStarted(ev.runId, ev.template, ev.params, ev.prompt, ev.ts);
        break;
      case 'route.progress': {
        const run = this.runFor(ev.runId, ev.ts);
        run.candidates = ev.candidates;
        run.progressCount++;
        run.nodes = ev.nodes ?? run.nodes;
        run.best = ev.best ?? run.best;
        this.rev.progress++;
        break;
      }
      case 'route.done': {
        const run = this.runFor(ev.runId, ev.ts);
        run.ours = { ...run.ours, ...toScore(ev.result) };
        run.winner = ev.result.path ?? run.winner;
        run.swapLinks = ev.result.swapLinks ?? run.swapLinks;
        run.done = true;
        this.rev.run++;
        this.rev.score++;
        const rr = this.reroute;
        if (rr && !rr.done && rr.runId && rr.runId === run.runId) {
          rr.afterOurs = run.ours.swaps;
          rr.ms = ev.result.elapsedMs ?? (Number.isFinite(ev.ts) ? ev.ts - rr.editTs : undefined);
          rr.done = true;
        }
        if (ev.result.feasible === false) this.setMessage(ev.result.reason ? `No route possible: ${ev.result.reason}` : 'No route possible on the current chip.', 'error');
        break;
      }
      case 'baseline.done': {
        const run = this.runFor(ev.runId, ev.ts);
        run.baseline = { ...run.baseline, ...toScore(ev.result) };
        run.baselineDone = true;
        this.rev.score++;
        const rr = this.reroute;
        if (rr && rr.runId && rr.runId === run.runId) rr.afterBaseline = run.baseline.swaps;
        break;
      }
      case 'sim.done': {
        const run = this.runFor(ev.runId, ev.ts);
        const col = isBaselineRouter(ev.router) ? run.baseline : run.ours;
        if (ev.fidelity !== undefined) col.fidelity = ev.fidelity;
        if (ev.success !== undefined) col.success = ev.success;
        this.rev.score++;
        break;
      }
      case 'verify.done': {
        const run = this.runFor(ev.runId, ev.ts);
        const col = isBaselineRouter(ev.router) ? run.baseline : run.ours;
        col.equivalent = ev.equivalent;
        this.rev.score++;
        break;
      }
      case 'explain.done':
        this.explanation = ev.sentences;
        this.rev.explain++;
        break;
      case 'status':
        this.modes = { ...this.modes, ...ev.modes };
        if (ev.text) this.setMessage(ev.text, 'info');
        this.rev.status++;
        break;
      case 'error':
        this.onError(ev);
        break;
      default:
        break;
    }
  }

  private runFor(runId: string | undefined, ts: number): RunView {
    if (!this.run || (runId && this.run.runId && runId !== this.run.runId)) {
      this.onRunStarted(runId, undefined, {}, undefined, ts);
    }
    return this.run!;
  }

  private onRunStarted(runId: string | undefined, template: string | undefined, params: Record<string, unknown>, prompt: string | undefined, ts: number): void {
    this.run = {
      runId,
      template,
      params,
      prompt,
      startedTs: ts,
      candidates: [],
      progressCount: 0,
      ours: {},
      baseline: {},
      done: false,
      baselineDone: false,
    };
    this.explanation = [];
    this.rev.explain++;
    this.rev.run++;
    this.rev.score++;
    this.rev.progress++;
    if (this.reroute && !this.reroute.done && !this.reroute.runId) this.reroute.runId = runId;
  }

  private onTwinUpdated(ev: Extract<InEvent, { type: 'twin.updated' }>): void {
    if (ev.twin) {
      this.twin = ev.twin;
    } else if (this.twin && ev.edit) {
      this.twin = applyEdit(this.twin, ev.edit);
    }
    if (this.twin && ev.version !== undefined) this.twin.version = ev.version;
    if (ev.edit) {
      const i = this.pending.findIndex((p) => sameEdit(p.edit, ev.edit!));
      if (i >= 0) this.pending.splice(i, 1);
      // A confirmed edit after a finished run starts a re-route.
      const prev = this.run;
      this.reroute = {
        edit: ev.edit,
        editTs: ev.ts,
        beforeOurs: prev?.done ? prev.ours.swaps : undefined,
        beforeBaseline: prev?.baselineDone ? prev.baseline.swaps : undefined,
        done: false,
      };
      this.rev.score++;
    }
    this.recomputeView();
  }

  private onError(ev: Extract<InEvent, { type: 'error' }>): void {
    let rolledBack = false;
    if (this.pending.length > 0 && (ev.commandType === undefined || ev.commandType === 'cmd.twin_edit')) {
      let i = ev.commandSeq !== undefined ? this.pending.findIndex((p) => p.cmdSeq === ev.commandSeq) : -1;
      if (i < 0 && ev.commandEdit) i = this.pending.findIndex((p) => sameEdit(p.edit, ev.commandEdit!));
      if (i < 0 && ev.commandSeq === undefined && !ev.commandEdit) i = 0; // Q10 fallback: oldest pending edit
      if (i >= 0) {
        this.pending.splice(i, 1);
        this.recomputeView();
        rolledBack = true;
      }
    }
    const what = ev.message ?? ev.code ?? 'command refused';
    this.setMessage(rolledBack ? `Edit undone: ${what}` : `Backend error: ${what}`, 'error');
  }

  // ---------- local actions ----------

  /** Optimistic edit: views show it on the next frame, before the backend answers. */
  localEdit(edit: TwinEdit, cmdSeq: number): void {
    this.pending.push({ edit, cmdSeq, baseVersion: this.twin?.version ?? 0, at: this.now() });
    this.recomputeView();
  }

  /** Undo a pending edit locally (it could not be sent). */
  dropPending(cmdSeq: number, why: string): void {
    const i = this.pending.findIndex((p) => p.cmdSeq === cmdSeq);
    if (i < 0) return;
    this.pending.splice(i, 1);
    this.recomputeView();
    this.setMessage(`Edit undone: ${why}`, 'error');
  }

  /** Attach the real command seq once the edit has been sent. */
  rebindPending(tmpSeq: number, cmdSeq: number, baseVersion: number): void {
    const p = this.pending.find((x) => x.cmdSeq === tmpSeq);
    if (p) {
      p.cmdSeq = cmdSeq;
      p.baseVersion = baseVersion;
    }
  }

  setConn(c: ConnState): void {
    if (c === this.conn) return;
    this.conn = c;
    this.rev.conn++;
    this.rev.status++;
  }

  setMessage(text: string, kind: 'info' | 'error' = 'info'): void {
    this.message = { text, kind, at: this.now() };
    this.rev.message++;
  }

  /** Forget everything (switching between mock and live). */
  reset(): void {
    this.lastSeq = 0;
    this.appliedCount = 0;
    this.duplicates = 0;
    this.skipped = 0;
    this.buffer.clear();
    this.twin = undefined;
    this.view = undefined;
    this.pending = [];
    this.run = undefined;
    this.reroute = undefined;
    this.explanation = [];
    this.modes = {};
    this.stage = -1;
    this.needResume = false;
    this.message = undefined;
    for (const k of Object.keys(this.rev) as Array<keyof Revs>) this.rev[k]++;
  }

  private recomputeView(): void {
    let v = this.twin;
    if (v) for (const p of this.pending) v = applyEdit(v, p.edit);
    this.view = v;
    this.rev.twin++;
  }

  // ---------- derived ----------

  /** A clear message when the current circuit cannot fit on the chip, else undefined. */
  noRouteReason(): string | undefined {
    if (!this.view || !this.run) return undefined;
    const need = qubitsNeeded(this.run.template, this.run.params);
    if (need === undefined) return undefined;
    const have = largestComponent(this.view);
    if (have >= need) return undefined;
    return `No route possible: the largest connected group has ${have} qubits, the circuit needs ${need}.`;
  }

  get provenOnly(): boolean {
    return !!(this.modes.proven_only || this.modes.proven);
  }
  get usingTemplate(): boolean {
    return !!(this.modes.using_template || this.modes.template);
  }
  get reconnecting(): boolean {
    return this.conn === 'reconnecting' || this.conn === 'connecting' || !!this.modes.reconnecting;
  }
}
