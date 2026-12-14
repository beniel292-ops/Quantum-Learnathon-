// Chip board: bevelled substrate, inset top layer, gold traces between linked qubits,
// qubit pads, edge contacts and corner screws. Built from the twin layout, so the
// traces follow whatever links the twin has.
import * as THREE from 'three';
import { DETAIL, PAL, finish, flatSlab, lathe, paint, single, small, torus, type AssetBuild, type Lod } from './kit';
import { BOARD_SIZE } from '../layout';

export interface BoardLayout {
  /** Qubit centres on the board, [x, z] in metres relative to the board centre. */
  qubits: Array<[number, number]>;
  /** Linked qubit index pairs. */
  links: Array<[number, number]>;
}

export function buildBoard(lod: Lod, layout: BoardLayout): AssetBuild {
  const d = DETAIL[lod];
  const sd = small(d);
  const W = BOARD_SIZE;
  const parts: THREE.BufferGeometry[] = [];

  // Substrate and inset top layer.
  parts.push(paint(flatSlab(W, W, 0.012, 0.024, 0.0035, d), PAL.darker));
  const top = flatSlab(W - 0.032, W - 0.032, 0.0026, 0.016, 0.0008, d);
  top.translate(0, 0.0118, 0);
  parts.push(paint(top, 0x1f2a38));
  const surface = 0.0144;

  // Gold traces: two parallel ribbons per link, with vias at each end.
  for (const [i, j] of layout.links) {
    const a = layout.qubits[i];
    const b = layout.qubits[j];
    if (!a || !b) continue;
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    const ang = Math.atan2(-dz, dx);
    for (const off of [-0.0055, 0.0055]) {
      const ribbon = flatSlab(len - 0.05, 0.0032, 0.0008, 0.0016, 0.0003, sd);
      ribbon.translate(0, surface, off);
      ribbon.rotateY(ang);
      ribbon.translate((a[0] + b[0]) / 2, 0, (a[1] + b[1]) / 2);
      parts.push(paint(ribbon, PAL.gold, { emissive: 0.04 }));
    }
    for (const t of [0.17, 0.83]) {
      const via = lathe([[0, 0], [0.0026, 0], [0.0026, 0.001], [0.0012, 0.0012], [0, 0.0012]], sd, 0.0003, 10);
      via.translate(a[0] + dx * t, surface, a[1] + dz * t);
      parts.push(paint(via, PAL.gold));
    }
  }

  // Qubit pads: a gold ring around a dark pad.
  for (const [x, z] of layout.qubits) {
    const pad = lathe([[0, 0], [0.037, 0], [0.037, 0.0008], [0.0345, 0.0012], [0, 0.0012]], sd, 0.0004, d.radial);
    pad.translate(x, surface, z);
    parts.push(paint(pad, PAL.navy));
    const ring = torus(0.0375, 0.0009, sd, Math.PI * 2, d.radial);
    ring.rotateX(Math.PI / 2);
    ring.translate(x, surface + 0.0006, z);
    parts.push(paint(ring, PAL.gold, { emissive: 0.05 }));
  }

  // Edge contacts along all four sides.
  const perSide = lod === 2 ? 5 : lod === 1 ? 7 : 9;
  const span = W - 0.11;
  for (let side = 0; side < 4; side++) {
    for (let k = 0; k < perSide; k++) {
      const u = -span / 2 + (span * k) / (perSide - 1);
      const c = flatSlab(0.011, 0.016, 0.0016, 0.002, 0.0005, sd);
      c.translate(u, 0.0118, W / 2 - 0.009);
      c.rotateY((side * Math.PI) / 2);
      parts.push(paint(c, PAL.gold, { emissive: 0.03 }));
    }
  }

  // Corner screws: domed head with a cross slot, sitting in a washer.
  const inset = W / 2 - 0.02;
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
    const x = sx * inset;
    const z = sz * inset;
    const washer = lathe([[0.004, 0], [0.0105, 0], [0.0105, 0.0012], [0.004, 0.0012]], sd, 0.0004);
    washer.translate(x, surface, z);
    parts.push(paint(washer, PAL.grey));
    const head = lathe([[0, 0], [0.0085, 0], [0.0085, 0.0018], [0.0065, 0.0034], [0.003, 0.0042], [0, 0.0043]], sd, 0.0007);
    head.translate(x, surface + 0.0012, z);
    parts.push(paint(head, PAL.light));
    for (const rot of [0, Math.PI / 2]) {
      const slot = flatSlab(0.011, 0.0016, 0.0012, 0.0006, 0, { ...sd, curve: 1 });
      slot.rotateY(rot + Math.PI / 4);
      slot.translate(x, surface + 0.0045, z);
      parts.push(paint(slot, PAL.darker));
    }
  }

  return single('board', finish(parts));
}
