// Every message type in the Q-Forge contract (handbook section 8), in one place.
// Wire shapes are as the contract states. Fields the contract does not pin down are
// optional here and listed in docs/CONTRACT_QUESTIONS.md. Parsing lives in parse.ts.

export const PROTOCOL_VERSION = 1;

// ---------- envelope ----------

export interface Envelope<T extends string = string, P = unknown> {
  v: number;
  seq: number;
  type: T;
  ts: number;
  run_id?: string;
  payload: P;
}

// ---------- twin ----------

export interface Qubit {
  id: number;
  pos: [number, number];
  t1_us?: number;
  readout_err?: number;
}

export interface Link {
  a: number;
  b: number;
  cx_err?: number;
  cx_ns?: number;
  up: boolean;
}

export interface Twin {
  twin_id: string;
  version: number;
  base_snapshot?: string;
  qubits: Qubit[];
  links: Link[];
}

export type EditOp = 'cut_link' | 'set_link_err' | 'set_qubit_err' | 'restore';

/** ASSUMPTION (contract question 4): link targets are {a, b}; qubit targets are {qubit}. */
export type EditTarget = { a: number; b: number } | { qubit: number };

export interface TwinEdit {
  op: EditOp;
  target: EditTarget;
  value?: number;
}

// ---------- normalised incoming events (output of parse.ts) ----------

export type LinkPair = [number, number];

export interface Candidate {
  /** Links the candidate route uses (contract sample: "path": [[1,3],[3,5]]). */
  path: LinkPair[];
  cost?: number;
}

export interface Guarantee {
  mode?: string;
  delta?: number;
}

export interface RouterResult {
  router?: string;
  cost?: number;
  swaps?: number;
  swapLinks?: LinkPair[];
  path?: LinkPair[];
  cx?: number;
  depth?: number;
  lowerBound?: number;
  guarantee?: Guarantee;
  elapsedMs?: number;
  feasible?: boolean;
  reason?: string;
}

export interface Base {
  seq: number;
  ts: number;
  runId?: string;
}

export type InEvent =
  | (Base & { type: 'hello'; protocol?: number; twin?: Twin; lastSeq?: number })
  | (Base & { type: 'twin.updated'; version?: number; edit?: TwinEdit; twin?: Twin })
  | (Base & { type: 'run.started'; template?: string; params: Record<string, unknown>; prompt?: string; routers?: string[] })
  | (Base & { type: 'route.progress'; candidates: Candidate[]; nodes?: number; best?: number })
  | (Base & { type: 'route.done'; result: RouterResult })
  | (Base & { type: 'baseline.done'; result: RouterResult })
  | (Base & { type: 'sim.done'; router?: string; fidelity?: number; success?: number })
  | (Base & { type: 'verify.done'; router?: string; equivalent?: boolean })
  | (Base & { type: 'explain.done'; sentences: string[] })
  | (Base & { type: 'status'; modes: Record<string, boolean>; text?: string })
  | (Base & { type: 'error'; code?: string; message?: string; commandSeq?: number; commandType?: string; commandEdit?: TwinEdit })
  | (Base & { type: 'ping' | 'pong' })
  | (Base & { type: 'unknown'; rawType: string });

export type InType = InEvent['type'];

// ---------- outgoing commands ----------

export type CircuitTemplate = 'ghz' | 'qft' | 'qaoa' | 'bv' | 'optimal';

export interface CmdRunPayload {
  template?: CircuitTemplate | string;
  params?: Record<string, unknown>;
  prompt?: string;
}

export interface CmdTwinEditPayload extends TwinEdit {
  base_version: number;
}

export interface CmdResumePayload {
  last_seq: number;
}

export type OutType = 'cmd.run' | 'cmd.twin_edit' | 'cmd.resume' | 'ping' | 'pong';
