// Parsing for every incoming message. Never throws: anything missing becomes
// undefined (views show "—"), unknown fields are ignored, unknown types become
// {type: 'unknown'}. Every guess about an unspecified field is tagged "Qn" and
// listed in docs/CONTRACT_QUESTIONS.md.
import type { Candidate, EditOp, EditTarget, Envelope, Guarantee, InEvent, Link, LinkPair, Qubit, RouterResult, Twin, TwinEdit } from './types';

type Obj = Record<string, unknown>;

export function isObj(x: unknown): x is Obj {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}
export function num(x: unknown): number | undefined {
  return typeof x === 'number' && Number.isFinite(x) ? x : undefined;
}
export function str(x: unknown): string | undefined {
  return typeof x === 'string' ? x : undefined;
}
export function bool(x: unknown): boolean | undefined {
  return typeof x === 'boolean' ? x : undefined;
}
function pair(x: unknown): LinkPair | undefined {
  if (Array.isArray(x) && x.length >= 2 && num(x[0]) !== undefined && num(x[1]) !== undefined) return [x[0] as number, x[1] as number];
  if (isObj(x) && num(x.a) !== undefined && num(x.b) !== undefined) return [x.a as number, x.b as number];
  return undefined;
}
function pairs(x: unknown): LinkPair[] | undefined {
  if (!Array.isArray(x)) return undefined;
  const out: LinkPair[] = [];
  for (const p of x) {
    const q = pair(p);
    if (q) out.push(q);
  }
  return out;
}

// ---------- twin ----------

export function parseTwin(x: unknown): Twin | undefined {
  if (!isObj(x) || !Array.isArray(x.qubits) || !Array.isArray(x.links)) return undefined;
  const qubits: Qubit[] = [];
  x.qubits.forEach((q, i) => {
    if (!isObj(q)) return;
    const id = num(q.id) ?? i;
    const p = pair(q.pos) ?? [i, 0];
    qubits.push({ id, pos: p, t1_us: num(q.t1_us), readout_err: num(q.readout_err) });
  });
  const links: Link[] = [];
  for (const l of x.links) {
    if (!isObj(l)) continue;
    const a = num(l.a);
    const b = num(l.b);
    if (a === undefined || b === undefined) continue;
    links.push({ a, b, cx_err: num(l.cx_err), cx_ns: num(l.cx_ns), up: bool(l.up) ?? true });
  }
  return {
    twin_id: str(x.twin_id) ?? '—',
    version: num(x.version) ?? 0,
    base_snapshot: str(x.base_snapshot),
    qubits,
    links,
  };
}

const OPS: readonly EditOp[] = ['cut_link', 'set_link_err', 'set_qubit_err', 'restore'];

export function parseTarget(x: unknown): EditTarget | undefined {
  if (isObj(x)) {
    const a = num(x.a);
    const b = num(x.b);
    if (a !== undefined && b !== undefined) return { a, b };
    const q = num(x.qubit) ?? num(x.q) ?? num(x.id); // Q4
    if (q !== undefined) return { qubit: q };
  }
  const p = pair(x);
  if (p) return { a: p[0], b: p[1] };
  if (num(x) !== undefined) return { qubit: x as number };
  return undefined;
}

export function parseEdit(x: unknown): TwinEdit | undefined {
  if (!isObj(x)) return undefined;
  const op = str(x.op) as EditOp | undefined;
  if (!op || !OPS.includes(op)) return undefined;
  const target = parseTarget(x.target);
  if (!target) return undefined;
  return { op, target, value: num(x.value) };
}

// ---------- results ----------

function parseGuarantee(x: unknown): Guarantee | undefined {
  if (!isObj(x)) return undefined;
  return { mode: str(x.mode), delta: num(x.delta) };
}

export function parseResult(p: Obj): RouterResult {
  const swapsRaw = p.swaps;
  const swapLinks = pairs(swapsRaw);
  return {
    router: str(p.router),
    cost: num(p.cost),
    // Q6: "swaps" may be a count or the list of links swapped on.
    swaps: num(swapsRaw) ?? (swapLinks ? swapLinks.length : undefined),
    swapLinks: swapLinks ?? pairs(p.swap_links),
    path: pairs(p.path) ?? pairs(p.links),
    cx: num(p.cx) ?? num(p.cx_count),
    depth: num(p.depth),
    lowerBound: num(p.proven_lower_bound),
    guarantee: parseGuarantee(p.guarantee),
    elapsedMs: num(p.elapsed_ms) ?? num(p.time_ms),
    feasible: bool(p.feasible),
    reason: str(p.reason),
  };
}

function parseCandidates(x: unknown): Candidate[] {
  if (!Array.isArray(x)) return [];
  const out: Candidate[] = [];
  for (const c of x.slice(0, 20)) {
    if (!isObj(c)) continue;
    const path = pairs(c.path) ?? [];
    out.push({ path, cost: num(c.cost) });
  }
  return out;
}

function normKey(s: string): string {
  return s.trim().toLowerCase().replace(/[\s-]+/g, '_');
}

/** Q9: status may be {mode, active}, {modes: [...]}, {labels: [...]} or {flag: bool}. */
function parseStatus(p: Obj): Record<string, boolean> {
  const modes: Record<string, boolean> = {};
  const mode = str(p.mode) ?? str(p.label);
  if (mode) modes[normKey(mode)] = bool(p.active) ?? bool(p.on) ?? true;
  for (const key of ['modes', 'labels', 'active_modes']) {
    const list = p[key];
    if (Array.isArray(list)) for (const m of list) if (typeof m === 'string') modes[normKey(m)] = true;
  }
  for (const [k, v] of Object.entries(p)) if (typeof v === 'boolean' && k !== 'active' && k !== 'on') modes[normKey(k)] = v;
  return modes;
}

function sentences(p: Obj): string[] {
  const s = p.sentences ?? p.lines ?? p.explanations;
  if (Array.isArray(s)) return s.filter((x): x is string => typeof x === 'string');
  const t = str(p.text) ?? str(p.explanation);
  if (t) return t.split(/(?<=[.!?])\s+/).filter((x) => x.length > 0);
  return [];
}

// ---------- envelope ----------

export function parseEnvelope(raw: unknown): Envelope<string, Obj> | undefined {
  let x = raw;
  if (typeof raw === 'string') {
    try {
      x = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  if (!isObj(x)) return undefined;
  const type = str(x.type);
  if (!type) return undefined;
  return {
    v: num(x.v) ?? 0,
    seq: num(x.seq) ?? NaN,
    type,
    ts: num(x.ts) ?? NaN,
    run_id: str(x.run_id),
    payload: isObj(x.payload) ? x.payload : {},
  };
}

export function toEvent(env: Envelope<string, Obj>): InEvent {
  const base = { seq: env.seq, ts: env.ts, runId: env.run_id };
  const p = env.payload;
  switch (env.type) {
    case 'hello':
      return { ...base, type: 'hello', protocol: num(p.protocol) ?? num(p.protocol_version) ?? num(p.v), twin: parseTwin(p.twin), lastSeq: num(p.last_seq) };
    case 'twin.updated':
      return { ...base, type: 'twin.updated', version: num(p.version), edit: parseEdit(p.edit), twin: parseTwin(p.twin) };
    case 'run.started':
      return {
        ...base,
        type: 'run.started',
        runId: env.run_id ?? str(p.run_id),
        template: str(p.template),
        params: isObj(p.params) ? p.params : {},
        prompt: str(p.prompt),
        routers: Array.isArray(p.routers) ? p.routers.filter((r): r is string => typeof r === 'string') : undefined,
      };
    case 'route.progress':
      return { ...base, type: 'route.progress', candidates: parseCandidates(p.candidates), nodes: num(p.nodes), best: num(p.best) };
    case 'route.done':
      return { ...base, type: 'route.done', result: parseResult(p) };
    case 'baseline.done':
      return { ...base, type: 'baseline.done', result: parseResult(p) };
    case 'sim.done':
      // Q7: names of the fidelity and success-estimate fields.
      return { ...base, type: 'sim.done', router: str(p.router), fidelity: num(p.fidelity), success: num(p.success_est) ?? num(p.success_estimate) ?? num(p.success) };
    case 'verify.done':
      return { ...base, type: 'verify.done', router: str(p.router), equivalent: bool(p.equivalent) ?? bool(p.ok) };
    case 'explain.done':
      return { ...base, type: 'explain.done', sentences: sentences(p) };
    case 'status':
      return { ...base, type: 'status', modes: parseStatus(p), text: str(p.text) ?? str(p.message) };
    case 'error': {
      // Q10: how the error points at the rejected command.
      const cmd = isObj(p.command) ? p.command : undefined;
      const cmdPayload = cmd && isObj(cmd.payload) ? cmd.payload : cmd;
      return {
        ...base,
        type: 'error',
        code: str(p.code),
        message: str(p.message),
        commandSeq: num(cmd?.seq) ?? num(p.command_seq) ?? num(p.cmd_seq),
        commandType: str(cmd?.type) ?? str(p.command_type),
        commandEdit: cmdPayload ? parseEdit(cmdPayload) : undefined,
      };
    }
    case 'ping':
    case 'pong':
      return { ...base, type: env.type };
    default:
      return { ...base, type: 'unknown', rawType: env.type };
  }
}

export function parseMessage(raw: unknown): InEvent | undefined {
  const env = parseEnvelope(raw);
  return env ? toEvent(env) : undefined;
}

/** Display helper: a number, or "—" when missing. */
export function fmt(n: number | undefined, digits = 0, suffix = ''): string {
  return n === undefined || !Number.isFinite(n) ? '—' : `${n.toFixed(digits)}${suffix}`;
}

export function sameTarget(a: EditTarget, b: EditTarget): boolean {
  if ('qubit' in a || 'qubit' in b) return 'qubit' in a && 'qubit' in b && a.qubit === b.qubit;
  return (a.a === b.a && a.b === b.b) || (a.a === b.b && a.b === b.a);
}

export function sameEdit(a: TwinEdit, b: TwinEdit): boolean {
  return a.op === b.op && sameTarget(a.target, b.target);
}
