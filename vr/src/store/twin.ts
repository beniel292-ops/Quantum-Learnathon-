// Pure helpers on the twin: apply an edit, find a link, size of the largest
// connected group of qubits (to explain "no route possible").
import type { Link, Twin, TwinEdit } from '../protocol/types';

export function cloneTwin(t: Twin): Twin {
  return {
    ...t,
    qubits: t.qubits.map((q) => ({ ...q, pos: [q.pos[0], q.pos[1]] as [number, number] })),
    links: t.links.map((l) => ({ ...l })),
  };
}

export function findLink(t: Twin, a: number, b: number): Link | undefined {
  return t.links.find((l) => (l.a === a && l.b === b) || (l.a === b && l.b === a));
}

/** Returns a new twin with the edit applied (the input is not changed). */
export function applyEdit(t: Twin, e: TwinEdit): Twin {
  const out = cloneTwin(t);
  const tg = e.target;
  if ('qubit' in tg) {
    const q = out.qubits.find((x) => x.id === tg.qubit);
    if (q && e.op === 'set_qubit_err' && e.value !== undefined) q.readout_err = e.value; // Q5
    return out;
  }
  const l = findLink(out, tg.a, tg.b);
  if (!l) return out;
  switch (e.op) {
    case 'cut_link':
      l.up = false;
      break;
    case 'restore':
      l.up = true;
      break;
    case 'set_link_err':
      if (e.value !== undefined) l.cx_err = e.value;
      break;
    default:
      break;
  }
  return out;
}

/** Size of the largest group of qubits joined by links that are up. */
export function largestComponent(t: Twin): number {
  const parent = new Map<number, number>();
  for (const q of t.qubits) parent.set(q.id, q.id);
  const find = (x: number): number => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r)!;
    let c = x;
    while (parent.get(c) !== r) {
      const n = parent.get(c)!;
      parent.set(c, r);
      c = n;
    }
    return r;
  };
  for (const l of t.links) {
    if (!l.up || !parent.has(l.a) || !parent.has(l.b)) continue;
    const ra = find(l.a);
    const rb = find(l.b);
    if (ra !== rb) parent.set(ra, rb);
  }
  const sizes = new Map<number, number>();
  let best = 0;
  for (const q of t.qubits) {
    const r = find(q.id);
    const s = (sizes.get(r) ?? 0) + 1;
    sizes.set(r, s);
    if (s > best) best = s;
  }
  return best;
}
