// Circuit buttons: a base and a separate pressable cap (its own node) carrying a
// distinct 3D icon per circuit. Y up; the cap moves down along Y when pressed.
import * as THREE from 'three';
import { DETAIL, PAL, alignY, finish, flatSlab, paint, rod, roundedRectPath, slab, sphere, torus, tube, type AssetBuild, type Detail, type Lod } from './kit';

export type CircuitKind = 'ghz' | 'qft' | 'qaoa' | 'bv' | 'optimal';
export const CIRCUIT_KINDS: readonly CircuitKind[] = ['ghz', 'qft', 'qaoa', 'bv', 'optimal'];

export const BUTTON_BASE_H = 0.016;
export const BUTTON_CAP_H = 0.012;
export const BUTTON_TRAVEL = 0.006;

const CAP_COLOR: Record<CircuitKind, number> = {
  ghz: 0x7fd6ff,
  qft: 0xb39bff,
  qaoa: 0x7fe3b8,
  bv: 0xffc27a,
  optimal: 0xf2f4f7,
};

/** Group id used to light each cap on hover (material group glow). */
export function capGroup(kind: CircuitKind): number {
  return CIRCUIT_KINDS.indexOf(kind) + 1;
}

const ICON = PAL.navy;

function iconGhz(d: Detail, y: number): THREE.BufferGeometry[] {
  // Star: one centre qubit entangled with four leaves (GHZ-5 on a star).
  const parts: THREE.BufferGeometry[] = [];
  const c = sphere(0.0052, d, -1);
  c.translate(0, y + 0.004, 0);
  parts.push(paint(c, ICON, { crease: false }));
  for (let k = 0; k < 4; k++) {
    const a = Math.PI / 4 + (k * Math.PI) / 2;
    const tip = new THREE.Vector3(Math.cos(a) * 0.0165, y + 0.003, Math.sin(a) * 0.0165);
    const spoke = alignY(rod(0.0013, 0.0125, d, 0.0003, 8), new THREE.Vector3(0, y + 0.004, 0), tip);
    parts.push(paint(spoke, ICON));
    const leaf = sphere(0.0034, d, -1);
    leaf.translate(tip.x, tip.y, tip.z);
    parts.push(paint(leaf, ICON, { crease: false }));
  }
  return parts;
}

function iconQft(d: Detail, y: number): THREE.BufferGeometry[] {
  // Frequency spectrum bars behind a sine wave.
  const parts: THREE.BufferGeometry[] = [];
  const heights = [0.004, 0.011, 0.007, 0.014, 0.005];
  heights.forEach((h, i) => {
    const bar = flatSlab(0.0042, 0.0042, h, 0.001, 0.0005, { ...d, curve: 2, bevel: 1 });
    bar.translate(-0.016 + i * 0.008, y, -0.007);
    parts.push(paint(bar, ICON));
  });
  const pts: THREE.Vector3[] = [];
  const n = 24;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    pts.push(new THREE.Vector3(-0.019 + t * 0.038, y + 0.0016, 0.009 + Math.sin(t * Math.PI * 4) * 0.0045));
  }
  parts.push(paint(tube(pts, 0.0011, { ...d, tube: Math.max(4, d.tube - 4) }, n * 2), ICON, { crease: false }));
  return parts;
}

function iconQaoa(d: Detail, y: number): THREE.BufferGeometry[] {
  // Cost landscape: a ridge line with a ball resting in the lowest valley.
  const parts: THREE.BufferGeometry[] = [];
  const hs = [0.004, 0.012, 0.006, 0.014, 0.0015, 0.01, 0.005];
  const pts = hs.map((h, i) => new THREE.Vector3(-0.019 + (i * 0.038) / (hs.length - 1), y + h, 0.002));
  parts.push(paint(tube(pts, 0.0016, { ...d, tube: Math.max(4, d.tube - 4) }, 48), ICON, { crease: false }));
  for (let i = 0; i < hs.length; i += 2) {
    const post = rod(0.0008, hs[i], d, 0.0002, 6);
    post.translate(pts[i].x, y, 0.002);
    parts.push(paint(post, ICON));
  }
  const ball = sphere(0.0036, d, -1);
  ball.translate(pts[4].x, pts[4].y + 0.0048, 0.002);
  parts.push(paint(ball, PAL.red, { emissive: 0.4, crease: false }));
  return parts;
}

function iconBv(d: Detail, y: number): THREE.BufferGeometry[] {
  // A key: Bernstein-Vazirani recovers a hidden string in one query.
  const parts: THREE.BufferGeometry[] = [];
  const bow = torus(0.0062, 0.0019, d, Math.PI * 2, Math.max(12, d.radial / 2));
  bow.rotateX(Math.PI / 2);
  bow.translate(-0.012, y + 0.002, 0);
  parts.push(paint(bow, ICON));
  const shaft = alignY(rod(0.0017, 0.024, d, 0.0004, 10), new THREE.Vector3(-0.0058, y + 0.002, 0), new THREE.Vector3(0.02, y + 0.002, 0));
  parts.push(paint(shaft, ICON));
  for (const [x, len] of [[0.0125, 0.0065], [0.0175, 0.0045]] as const) {
    const tooth = flatSlab(0.0032, len, 0.0034, 0.0006, 0.0003, { ...d, curve: 1, bevel: 1 });
    tooth.translate(x, y + 0.0004, len / 2 + 0.0005);
    parts.push(paint(tooth, ICON));
  }
  return parts;
}

function iconOptimal(d: Detail, y: number): THREE.BufferGeometry[] {
  // A badge: ring with a raised check mark.
  const parts: THREE.BufferGeometry[] = [];
  const ring = torus(0.0165, 0.0017, d);
  ring.rotateX(Math.PI / 2);
  ring.translate(0, y + 0.0018, 0);
  parts.push(paint(ring, ICON));
  const check = [new THREE.Vector3(-0.009, y + 0.003, -0.0005), new THREE.Vector3(-0.0025, y + 0.003, 0.0065), new THREE.Vector3(0.0095, y + 0.003, -0.0075)];
  const path = new THREE.CurvePath<THREE.Vector3>();
  path.add(new THREE.LineCurve3(check[0], check[1]));
  path.add(new THREE.LineCurve3(check[1], check[2]));
  parts.push(paint(new THREE.TubeGeometry(path, 24, 0.0022, Math.max(5, d.tube - 2), false), PAL.teal, { emissive: 0.35 }));
  for (const p of [check[0], check[1], check[2]]) {
    const cap = sphere(0.0022, d, -2);
    cap.translate(p.x, p.y, p.z);
    parts.push(paint(cap, PAL.teal, { emissive: 0.35, crease: false }));
  }
  return parts;
}

const ICONS: Record<CircuitKind, (d: Detail, y: number) => THREE.BufferGeometry[]> = {
  ghz: iconGhz,
  qft: iconQft,
  qaoa: iconQaoa,
  bv: iconBv,
  optimal: iconOptimal,
};

export function buildButtonBase(lod: Lod): THREE.BufferGeometry {
  const d = DETAIL[lod];
  const parts: THREE.BufferGeometry[] = [];
  parts.push(paint(flatSlab(0.078, 0.078, BUTTON_BASE_H, 0.013, 0.003, d), PAL.dark));
  // Gold trim around the cap well.
  const trim = slab(0.07, 0.07, 0.0014, 0.011, 0.0004, d, roundedRectPath(0.064, 0.064, 0.009));
  trim.rotateX(-Math.PI / 2);
  trim.translate(0, BUTTON_BASE_H, 0);
  parts.push(paint(trim, PAL.gold, { emissive: 0.05 }));
  // Status light strip on the front edge (takes the instance tint).
  const strip = flatSlab(0.04, 0.004, 0.0016, 0.0015, 0.0004, d);
  strip.translate(0, BUTTON_BASE_H - 0.004, 0.0372);
  strip.rotateX(0);
  parts.push(paint(strip, PAL.white, { tint: 1, emissive: 1 }));
  return finish(parts);
}

export function buildButtonCap(lod: Lod, kind: CircuitKind): THREE.BufferGeometry {
  const d = DETAIL[lod];
  const parts: THREE.BufferGeometry[] = [];
  parts.push(paint(flatSlab(0.06, 0.06, BUTTON_CAP_H, 0.011, 0.0026, d), CAP_COLOR[kind], { emissive: 0.18, group: capGroup(kind) }));
  for (const p of ICONS[kind](d, BUTTON_CAP_H)) parts.push(p);
  return finish(parts);
}

export function buildCircuitButton(lod: Lod, kind: CircuitKind): AssetBuild {
  return {
    nodes: [
      { name: 'base', geometry: buildButtonBase(lod), position: [0, 0, 0] },
      { name: 'cap', geometry: buildButtonCap(lod, kind), position: [0, BUTTON_BASE_H, 0] },
    ],
  };
}
