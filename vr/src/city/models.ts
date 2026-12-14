// Procedural models for the city around the user's rooftop. Real-world metres.
//
// Buildings are modelled once in a unit footprint (x and z in -0.5..0.5, height 0..1)
// and sized per instance, so one InstancedMesh draws hundreds of them. Their mask
// attribute (see models/kit.ts) is read by the city material (city/material.ts):
//   group 1 = facade (procedural windows), group 2 = neon trim (colour per building),
//   emissive > 0 = self-lit parts (lamp heads, car lights, aviation light).
// The rooftop, billboard frame, street lamps and cars are modelled at real size.
import * as THREE from 'three';
import { DETAIL, alignY, finish, lathe, paint, rod, single, torus, tube, type AssetBuild, type Lod } from '../models/kit';
import { ROOF } from '../layout';

const WHITE = 0xffffff;
const ROOF_TOP = 0x30343c;
const FACADE = { group: 1, tint: 1 } as const;
const NEON = { group: 2, emissive: 1 } as const;

// ---------------------------------------------------------------- geometry helpers

type Pt = [number, number];

/** Vertical prism over a convex footprint (x, z), walls from y0 to y1, optional top cap. No bottom. */
export function prism(pts: Pt[], y0: number, y1: number, walls = true, top = true): THREE.BufferGeometry {
  const pos: number[] = [];
  let cx = 0;
  let cz = 0;
  for (const p of pts) {
    cx += p[0] / pts.length;
    cz += p[1] / pts.length;
  }
  const ab = new THREE.Vector3();
  const ac = new THREE.Vector3();
  const tri = (a: number[], b: number[], c: number[], out: THREE.Vector3) => {
    ab.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    ac.set(c[0] - a[0], c[1] - a[1], c[2] - a[2]);
    if (ab.cross(ac).dot(out) < 0) pos.push(...a, ...c, ...b);
    else pos.push(...a, ...b, ...c);
  };
  const out = new THREE.Vector3();
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    if (walls) {
      out.set((a[0] + b[0]) / 2 - cx, 0, (a[1] + b[1]) / 2 - cz);
      tri([a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], out);
      tri([a[0], y0, a[1]], [b[0], y1, b[1]], [a[0], y1, a[1]], out);
    }
    if (top) {
      out.set(0, 1, 0);
      tri([cx, y1, cz], [a[0], y1, a[1]], [b[0], y1, b[1]], out);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

export function rect(w: number, d: number, x = 0, z = 0): Pt[] {
  return [[x - w / 2, z - d / 2], [x + w / 2, z - d / 2], [x + w / 2, z + d / 2], [x - w / 2, z + d / 2]];
}

/** Regular polygon footprint (radius to corners). */
export function poly(n: number, r: number, rot = Math.PI / n): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) out.push([Math.cos(rot + (i / n) * Math.PI * 2) * r, Math.sin(rot + (i / n) * Math.PI * 2) * r]);
  return out;
}

/** Box with all six faces, bottom at y0. */
function block(w: number, h: number, d: number, x: number, y0: number, z: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d);
  g.translate(x, y0 + h / 2, z);
  return g;
}

/** Four strips along the edge of a rectangle (a parapet). */
function rim(w: number, d: number, t: number, y0: number, h: number, x = 0, z = 0): THREE.BufferGeometry[] {
  return [
    prism(rect(w, t, x, z - d / 2 + t / 2), y0, y0 + h),
    prism(rect(w, t, x, z + d / 2 - t / 2), y0, y0 + h),
    prism(rect(t, d - 2 * t, x - w / 2 + t / 2, z), y0, y0 + h),
    prism(rect(t, d - 2 * t, x + w / 2 - t / 2, z), y0, y0 + h),
  ];
}

/** Body of a tier: facade walls plus a dark roof cap. */
function tier(pts: Pt[], y0: number, y1: number): THREE.BufferGeometry[] {
  return [paint(prism(pts, y0, y1, true, false), WHITE, FACADE), paint(prism(pts, y0, y1, false, true), ROOF_TOP)];
}

/** Neon band hugging the top of a tier, slightly proud of the facade. */
function band(pts: Pt[], y1: number, h: number, grow = 1.012): THREE.BufferGeometry {
  return paint(prism(pts.map(([x, z]) => [x * grow, z * grow] as Pt), y1 - h, y1, true, false), WHITE, NEON);
}

// ---------------------------------------------------------------- buildings (unit footprint)

export type Arch = 'tower' | 'slab' | 'octagon' | 'plain';
export const ARCHES: Arch[] = ['tower', 'slab', 'octagon', 'plain'];

/** Setback tower: three tiers, neon trim on each step, roof plant and a mast with a red light. */
export function buildTower(lod: Lod): AssetBuild {
  const tiers: Array<[number, number, number]> = [[1, 0, 0.62], [0.78, 0.62, 0.84], [0.56, 0.84, 1]];
  const parts: THREE.BufferGeometry[] = [];
  for (const [s, y0, y1] of tiers) {
    parts.push(...tier(rect(s, s), y0, y1));
    if (lod < 2 || y1 === 1) parts.push(band(rect(s, s), y1, 0.008));
    if (lod === 0) for (const r of rim(s, s, 0.012, y1, 0.006)) parts.push(paint(r, 0x4a505a));
  }
  if (lod < 2) parts.push(paint(prism(rect(0.24, 0.3, 0.06, -0.04), 1, 1.03), 0x3b4049));
  if (lod === 0) {
    parts.push(paint(prism(rect(0.012, 0.012, -0.1, 0.1), 1, 1.13), 0x6a707a));
    parts.push(paint(prism(rect(0.02, 0.02, -0.1, 0.1), 1.125, 1.135), 0xff3b30, { emissive: 1 }));
  }
  return single('tower', finish(parts));
}

/** Office slab: body, inset crown with neon, roof plant and a wooden water tank. */
export function buildSlab(lod: Lod): AssetBuild {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(...tier(rect(1, 1), 0, 0.95));
  if (lod < 2) {
    parts.push(...tier(rect(0.94, 0.94), 0.95, 1));
    parts.push(band(rect(0.94, 0.94), 1, 0.012));
    parts.push(paint(prism(rect(0.3, 0.22, -0.18, 0.12), 1, 1.025), 0x3b4049));
  }
  if (lod === 0) {
    for (const r of rim(0.94, 0.94, 0.01, 1, 0.006)) parts.push(paint(r, 0x4a505a));
    // Street-level lobby: dark glass, softly lit.
    parts.push(paint(prism(rect(1.004, 1.004), 0, 0.03, true, false), 0x10151c, { emissive: 0.15 }));
    // Water tank on legs.
    const tank: THREE.BufferGeometry[] = [paint(prism(poly(8, 0.05), 1.03, 1.065), 0x5a4232), paint(prism(poly(8, 0.054), 1.065, 1.072), 0x3b3f46)];
    for (const [x, z] of rect(0.06, 0.06)) tank.push(paint(prism(rect(0.006, 0.006, x, z), 1, 1.03), 0x2b2f36));
    for (const g of tank) parts.push(g.translate(0.2, 0, -0.2));
  }
  return single('slab', finish(parts));
}

/** Octagonal tower with a stepped spire. */
export function buildOctagon(lod: Lod): AssetBuild {
  const parts: THREE.BufferGeometry[] = [];
  const o1 = poly(8, 0.5);
  if (lod === 2) {
    parts.push(...tier(o1, 0, 1), band(o1, 1, 0.01));
    return single('octagon', finish(parts));
  }
  const o2 = poly(8, 0.4);
  parts.push(...tier(o1, 0, 0.72), band(o1, 0.72, 0.008));
  parts.push(...tier(o2, 0.72, 0.9), band(o2, 0.9, 0.008));
  const steps = lod === 0 ? 3 : 2;
  for (let i = 0; i < steps; i++) {
    const r0 = 0.32 - i * 0.09;
    const y0 = 0.9 + i * 0.03;
    parts.push(paint(prism(poly(8, r0), y0, y0 + 0.03), 0x58606c));
    if (lod === 0) parts.push(band(poly(8, r0), y0 + 0.03, 0.004, 1.02));
  }
  parts.push(paint(prism(poly(4, 0.012), 0.9 + steps * 0.03, 1.08), 0x7a808a));
  return single('octagon', finish(parts));
}

/** Plain box: our own tower below the roof, and the farthest buildings. */
export function buildPlain(_lod: Lod): AssetBuild {
  return single('plain', finish(tier(rect(1, 1), 0, 1)));
}

export const BUILDERS: Record<Arch, (lod: Lod) => AssetBuild> = {
  tower: buildTower,
  slab: buildSlab,
  octagon: buildOctagon,
  plain: buildPlain,
};

// ---------------------------------------------------------------- street furniture and cars

/** Street lamp: 8 m pole, arm along +X, warm lamp head. Kept light: there are ~200 of them. */
export function buildStreetlight(lod: Lod): AssetBuild {
  const seg = lod === 0 ? 8 : lod === 1 ? 6 : 4;
  const parts: THREE.BufferGeometry[] = [];
  if (lod < 2) {
    const prof: Array<[number, number]> = lod === 0 ? [[0, 0], [0.16, 0], [0.16, 0.5], [0.09, 0.65], [0.08, 8.0], [0, 8.0]] : [[0, 0], [0.14, 0], [0.08, 0.6], [0.08, 8.0], [0, 8.0]];
    parts.push(paint(new THREE.LatheGeometry(prof.map(([x, y]) => new THREE.Vector2(x, y)), seg), 0x3a4048));
  } else {
    parts.push(paint(prism(poly(4, 0.1), 0, 8, true, false), 0x3a4048));
  }
  if (lod === 0) {
    const pts = [new THREE.Vector3(0, 7.6, 0), new THREE.Vector3(0.3, 8.15, 0), new THREE.Vector3(1.0, 8.3, 0), new THREE.Vector3(1.6, 8.25, 0)];
    parts.push(paint(tube(pts, 0.05, { ...DETAIL[0], tube: 5 }, 6), 0x3a4048));
  } else {
    parts.push(paint(prism(rect(1.6, 0.1, 0.8, 0), 8.1, 8.2, true, false), 0x3a4048));
  }
  parts.push(paint(prism(rect(0.75, 0.32, 1.75, 0), 8.1, 8.26), 0x2b3038));
  const lamp = prism(rect(0.62, 0.24, 1.75, 0), 8.06, 8.1, false, true);
  lamp.rotateX(Math.PI).translate(0, 16.16, 0);
  parts.push(paint(lamp, 0xffd9a0, { emissive: 1 }));
  return single('streetlight', finish(parts));
}

/** Car facing +X: tinted body, dark cabin, head and tail lights. 4.4 m long. */
export function buildCar(lod: Lod): AssetBuild {
  const parts: THREE.BufferGeometry[] = [];
  const W = 1.8;
  const profile: Pt[] =
    lod === 0
      ? [[-2.2, 0.32], [2.2, 0.32], [2.25, 0.55], [2.1, 0.78], [0.9, 0.86], [-1.9, 0.9], [-2.2, 0.78]]
      : [[-2.2, 0.32], [2.2, 0.32], [2.2, 0.8], [-2.2, 0.85]];
  const body = new THREE.ExtrudeGeometry(new THREE.Shape(profile.map(([x, y]) => new THREE.Vector2(x, y))), { depth: W, bevelEnabled: false });
  body.translate(0, 0, -W / 2);
  parts.push(paint(body, 0xffffff, { tint: 1 }));
  const cabin: Pt[] = lod === 2 ? [[-1.4, 0.85], [0.8, 0.85], [0.3, 1.35], [-1.2, 1.35]] : [[-1.6, 0.88], [0.85, 0.86], [0.15, 1.38], [-1.25, 1.42], [-1.7, 1.05]];
  const cab = new THREE.ExtrudeGeometry(new THREE.Shape(cabin.map(([x, y]) => new THREE.Vector2(x, y))), { depth: W - 0.16, bevelEnabled: false });
  cab.translate(0, 0, -(W - 0.16) / 2);
  parts.push(paint(cab, 0x0d1118));
  if (lod === 0) {
    for (const x of [-1.4, 1.4]) {
      for (const z of [-W / 2 + 0.02, W / 2 - 0.02]) {
        const w = new THREE.CylinderGeometry(0.34, 0.34, 0.22, 10);
        w.rotateX(Math.PI / 2);
        w.translate(x, 0.34, z);
        parts.push(paint(w, 0x111317));
      }
    }
  }
  if (lod === 0) {
    for (const z of [-0.62, 0.62]) {
      parts.push(paint(block(0.06, 0.14, 0.34, 2.22, 0.56, z), 0xfff4dc, { emissive: 1 }));
      parts.push(paint(block(0.06, 0.12, 0.38, -2.22, 0.62, z), 0xff2a2a, { emissive: 1 }));
    }
  } else {
    // One light bar front and back: a single quad each, facing out.
    const head = new THREE.PlaneGeometry(1.6, 0.14).rotateY(Math.PI / 2).translate(2.215, 0.63, 0);
    const tail = new THREE.PlaneGeometry(1.6, 0.12).rotateY(-Math.PI / 2).translate(-2.215, 0.69, 0);
    parts.push(paint(head, 0xfff4dc, { emissive: 1, crease: false }), paint(tail, 0xff2a2a, { emissive: 1, crease: false }));
  }
  return single('car', finish(parts));
}

// ---------------------------------------------------------------- the user's rooftop

/**
 * The roof the user stands on: deck top at y = 0 (local-floor), parapet with a steel
 * rail, stair hut, HVAC units, a water tower, an antenna mast with a steady red light,
 * and floor lights leading to the table. Life size.
 */
export function buildRooftop(lod: Lod): AssetBuild {
  const d = DETAIL[lod];
  const { x0, x1, z0, z1 } = ROOF;
  const W = x1 - x0;
  const D = z1 - z0;
  const cx = (x0 + x1) / 2;
  const cz = (z0 + z1) / 2;
  const parts: THREE.BufferGeometry[] = [];
  const thin = { ...d, tube: lod === 0 ? 8 : lod === 1 ? 6 : 4 };

  // Deck slab and a paved square around the table.
  parts.push(paint(block(W, 0.3, D, cx, -0.3, cz), 0x3a3e45));
  parts.push(paint(prism(rect(3.2, 3.2, 0, -0.4), -0.001, 0.004), 0x4c525b));
  // Parapet with coping, all round.
  const PT = 0.25;
  for (const g of rim(W, D, PT, 0, 0.55, cx, cz)) parts.push(paint(g, 0x50555e));
  for (const g of rim(W + 0.06, D + 0.06, PT + 0.08, 0.55, 0.06, cx, cz)) parts.push(paint(g, 0x6b717b));
  // Steel guard rail, 1.1 m, on posts standing on the deck just inside the parapet.
  const railY = 1.1;
  const inset = PT + 0.15;
  const corners = [
    new THREE.Vector3(x0 + inset, 0, z0 + inset),
    new THREE.Vector3(x1 - inset, 0, z0 + inset),
    new THREE.Vector3(x1 - inset, 0, z1 - inset),
    new THREE.Vector3(x0 + inset, 0, z1 - inset),
  ];
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    for (const [y, rad] of [[railY, 0.025], [0.8, 0.014]] as Array<[number, number]>) {
      const g = rod(rad, a.distanceTo(b), thin, 0, thin.tube);
      parts.push(paint(alignY(g, a.clone().setY(y), b.clone().setY(y)), 0x9aa3ae));
    }
    const n = Math.max(2, Math.round(a.distanceTo(b) / 1.5));
    for (let k = 0; k < n; k++) {
      const p = a.clone().lerp(b, k / n);
      parts.push(paint(rod(0.02, railY, thin, 0, thin.tube).translate(p.x, 0, p.z), 0x8a939e));
    }
  }

  // Stair hut at the back, with a door and a lamp over it.
  parts.push(paint(block(2.6, 2.6, 2.2, 3.6, 0, 5.0), 0x4a4f57));
  parts.push(paint(block(2.8, 0.12, 2.4, 3.6, 2.6, 5.0), 0x343840));
  parts.push(paint(block(0.95, 2.05, 0.06, 3.6, 0, 3.88), 0x2a2f36));
  parts.push(paint(block(0.05, 0.05, 0.08, 3.95, 1.0, 3.82), 0x9aa3ae));
  parts.push(paint(block(0.4, 0.08, 0.2, 3.6, 2.25, 3.8), 0xfff0d0, { emissive: 1 }));

  // HVAC units with fan rings.
  for (const [x, z] of [[-4.2, 3.2], [-4.2, 5.4]] as Array<[number, number]>) {
    parts.push(paint(block(1.8, 1.0, 1.4, x, 0.1, z), 0x6b717b));
    parts.push(paint(block(1.9, 0.1, 1.5, x, 0, z), 0x3b3f46));
    for (const fx of [-0.42, 0.42]) {
      const ring = torus(0.32, 0.03, { ...d, tube: lod === 0 ? 6 : 4 });
      ring.rotateX(Math.PI / 2);
      ring.translate(x + fx, 1.12, z);
      parts.push(paint(ring, 0x50555e));
      const grille = lathe([[0, 1.1], [0.3, 1.1], [0.3, 1.11], [0, 1.11]], d, 0, Math.max(10, d.radial / 2));
      grille.translate(x + fx, 0, z);
      parts.push(paint(grille, 0x1b2129));
    }
    parts.push(paint(block(0.3, 0.3, 1.0, x + 1.05, 0.5, z), 0x7d848e));
  }

  // Water tower: wooden tank with steel hoops on a braced steel frame.
  const tx = -1.8;
  const tz = 5.6;
  const legH = 2.2;
  const legs = rect(1.8, 1.8);
  for (const [lx, lz] of legs) parts.push(paint(rod(0.06, legH, thin, 0, thin.tube).translate(tx + lx, 0, tz + lz), 0x3a4048));
  for (const [a, b] of [[0, 2], [1, 3]]) {
    const pa = new THREE.Vector3(tx + legs[a][0], 0.2, tz + legs[a][1]);
    const pb = new THREE.Vector3(tx + legs[b][0], legH, tz + legs[b][1]);
    parts.push(paint(alignY(rod(0.025, pa.distanceTo(pb), thin, 0, 4), pa, pb), 0x3a4048));
  }
  parts.push(paint(block(2.2, 0.12, 2.2, tx, legH, tz), 0x2b2f36));
  const tank = lathe([[0, legH + 0.12], [1.05, legH + 0.12], [1.08, legH + 1.5], [1.04, legH + 2.9], [0, legH + 2.9]], d, 0.02);
  parts.push(paint(tank.translate(tx, 0, tz), 0x6a4a35));
  for (const y of [0.6, 1.4, 2.2]) {
    const hoop = torus(1.085, 0.02, { ...d, tube: 4 });
    hoop.rotateX(Math.PI / 2);
    hoop.translate(tx, legH + 0.12 + y, tz);
    parts.push(paint(hoop, 0x2b2f36));
  }
  parts.push(paint(lathe([[0, legH + 2.88], [1.16, legH + 2.88], [0, legH + 3.7]], d, 0).translate(tx, 0, tz), 0x3b3f46));

  // Antenna mast with a steady (never blinking) red aviation light.
  const mx = 5.3;
  const mz = 6.0;
  parts.push(paint(block(0.6, 0.3, 0.6, mx, 0, mz), 0x50555e));
  parts.push(paint(rod(0.05, 7.5, thin, 0, thin.tube).translate(mx, 0.3, mz), 0xb7bec8));
  for (let i = 0; i < 6; i++) {
    const y = 1.2 + i * 1.05;
    const s = 0.55 - i * 0.07;
    parts.push(paint(block(s, 0.04, 0.04, mx, y, mz), 0x9aa3ae));
    parts.push(paint(block(0.04, 0.04, s, mx, y, mz), 0x9aa3ae));
  }
  parts.push(paint(new THREE.IcosahedronGeometry(0.09, lod === 0 ? 1 : 0).translate(mx, 7.85, mz), 0xff3b30, { emissive: 1, crease: false }));

  // Floor lights: two rows of glowing studs leading from where the user stands to the table.
  for (const x of [-0.95, 0.95]) {
    for (let k = 0; k < 4; k++) {
      const stud = lathe([[0, 0], [0.045, 0], [0.04, 0.012], [0, 0.012]], d, 0, lod === 0 ? 12 : 8);
      parts.push(paint(stud.translate(x, 0, 1.2 - k * 0.75), 0x7fe0ff, { emissive: 0.9, crease: false }));
    }
  }
  return single('rooftop', finish(parts));
}

// ---------------------------------------------------------------- billboard frame

/** Steel frame, brackets and catwalk for the city billboard. Screen face at z = 0, facing +Z, centred. */
export function buildBillboardFrame(lod: Lod, w: number, h: number, legs = 0): AssetBuild {
  const d = DETAIL[lod];
  const parts: THREE.BufferGeometry[] = [];
  const t = 0.45;
  parts.push(paint(block(w + 2 * t, t, 1.0, 0, h / 2, -0.4), 0x2b3038));
  parts.push(paint(block(w + 2 * t, t, 1.0, 0, -h / 2 - t, -0.4), 0x2b3038));
  parts.push(paint(block(t, h, 1.0, -w / 2 - t / 2, -h / 2, -0.4), 0x2b3038));
  parts.push(paint(block(t, h, 1.0, w / 2 + t / 2, -h / 2, -0.4), 0x2b3038));
  parts.push(paint(block(w, h, 0.6, 0, -h / 2, -0.7), 0x14181e));
  // Steel legs and braces down to the roof it stands on (legs = metres below the catwalk).
  if (legs > 0) {
    const bottom = -h / 2 - 0.45 - 1.2 - legs;
    for (const x of [-w / 2 + 0.5, -w / 6, w / 6, w / 2 - 0.5]) {
      for (const z of [-0.6, -3.2]) parts.push(paint(prism(rect(0.35, 0.35, x, z), bottom, h / 2), 0x3a4048));
      const a = new THREE.Vector3(x, bottom, -0.6);
      const b = new THREE.Vector3(x, bottom + legs, -3.2);
      parts.push(paint(alignY(rod(0.08, a.distanceTo(b), d, 0, 4), a, b), 0x3a4048));
    }
    for (const y of [bottom + legs * 0.5, -h / 2, h / 2 - 1]) parts.push(paint(prism(rect(w - 0.6, 0.25, 0, -3.2), y, y + 0.25, true, false), 0x3a4048));
  }
  // Catwalk under the screen with a rail and up-lights.
  const cy = -h / 2 - t - 1.2;
  parts.push(paint(block(w + 1.6, 0.1, 1.4, 0, cy, 0.2), 0x3a4048));
  const n = lod === 0 ? 14 : 8;
  for (let i = 0; i <= n; i++) {
    const x = -w / 2 - 0.8 + (i / n) * (w + 1.6);
    parts.push(paint(rod(0.04, 1.1, d, 0, lod === 0 ? 6 : 4).translate(x, cy + 0.1, 0.85), 0x8a939e));
  }
  const railA = new THREE.Vector3(-w / 2 - 0.8, cy + 1.2, 0.85);
  const railB = new THREE.Vector3(w / 2 + 0.8, cy + 1.2, 0.85);
  parts.push(paint(alignY(rod(0.05, railA.distanceTo(railB), d, 0, 6), railA, railB), 0x8a939e));
  for (let i = 0; i < 6; i++) {
    const x = -w / 2 + (i + 0.5) * (w / 6);
    parts.push(paint(block(0.5, 0.25, 0.4, x, cy + 0.1, 0.6), 0x2b3038));
    parts.push(paint(block(0.4, 0.04, 0.3, x, cy + 0.35, 0.6), 0xfff0d0, { emissive: 1 }));
  }
  // Neon outline round the screen.
  parts.push(paint(block(w + 0.2, 0.12, 0.12, 0, h / 2 + 0.02, 0.06), WHITE, NEON));
  parts.push(paint(block(w + 0.2, 0.12, 0.12, 0, -h / 2 - 0.14, 0.06), WHITE, NEON));
  parts.push(paint(block(0.12, h, 0.12, -w / 2 - 0.06, -h / 2, 0.06), WHITE, NEON));
  parts.push(paint(block(0.12, h, 0.12, w / 2 + 0.06, -h / 2, 0.06), WHITE, NEON));
  return single('billboard', finish(parts));
}
