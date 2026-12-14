// Link (coupler) and broken link. Built along +X, centred, for a link of length L
// between qubit centres. The instance matrix scales X by actualLength / L.
import * as THREE from 'three';
import { DETAIL, PAL, finish, lathe, paint, rng, rod, single, tube, type AssetBuild, type Detail, type Lod } from './kit';
import { LINK_Y, QUBIT_SPACING } from '../layout';

export const LINK_MODEL_LENGTH = QUBIT_SPACING;
const CLEAR = 0.031; // qubit footprint radius kept clear at each end

/** Rotate a +Y-built part so +Y points along +X (sign 1) or -X (sign -1). */
function alongX(g: THREE.BufferGeometry, sign: 1 | -1, droop = 0): THREE.BufferGeometry {
  g.rotateZ(sign === 1 ? -Math.PI / 2 - droop : Math.PI / 2 + droop);
  return g;
}

class Helix extends THREE.Curve<THREE.Vector3> {
  constructor(private x0: number, private x1: number, private r: number, private turns: number) {
    super();
  }
  override getPoint(t: number, target = new THREE.Vector3()): THREE.Vector3 {
    const a = t * this.turns * Math.PI * 2;
    return target.set(this.x0 + (this.x1 - this.x0) * t, Math.cos(a) * this.r, Math.sin(a) * this.r);
  }
}

function collar(d: Detail): THREE.BufferGeometry {
  return lathe([[0.0042, 0], [0.0069, 0], [0.0069, 0.0072], [0.0042, 0.0072]], d, 0.0012, Math.max(12, d.radial / 2));
}

export function buildLink(lod: Lod, L = LINK_MODEL_LENGTH): AssetBuild {
  const d = DETAIL[lod];
  const half = L / 2 - CLEAR;
  const parts: THREE.BufferGeometry[] = [];

  // Coupler tube (tinted by error rate).
  const t = alongX(rod(0.0042, half * 2, d, 0.0006, Math.max(12, d.radial / 2)), 1);
  t.translate(-half, LINK_Y, 0);
  parts.push(paint(t, PAL.white, { tint: 1, emissive: 0.22 }));

  // End collars and their posts down to the board.
  for (const s of [-1, 1] as const) {
    const c = alongX(collar(d), 1);
    c.translate(s === -1 ? -half : half - 0.0072, LINK_Y, 0);
    parts.push(paint(c, PAL.dark));
    const post = rod(0.0018, LINK_Y - 0.004, d, 0.0004, Math.max(8, d.radial / 4));
    post.translate(s * (half - 0.0036), 0, 0);
    parts.push(paint(post, PAL.gold));
  }

  // Resonator coil wound around the middle of the tube.
  const turns = lod === 2 ? 4 : 7;
  const coil = new THREE.TubeGeometry(new Helix(-half + 0.011, half - 0.011, 0.0061, turns), turns * (lod === 0 ? 18 : lod === 1 ? 10 : 6), 0.001, Math.max(4, d.tube - 4), false);
  coil.translate(0, LINK_Y, 0);
  parts.push(paint(coil, PAL.copper, { emissive: 0.06, crease: false }));

  return single('link', finish(parts));
}

/** Torn tube end: top cap pushed down by a deterministic jagged profile. */
function tornRod(r: number, len: number, d: Detail, seed: number): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(r, r, len, Math.max(12, d.radial / 2), 3, false);
  g.translate(0, len / 2, 0);
  const p = g.attributes.position;
  const phase = seed * 1.7;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    if (y < len - 1e-6) continue;
    const a = Math.atan2(p.getZ(i), p.getX(i));
    const rr = Math.hypot(p.getX(i), p.getZ(i));
    const jag = rr < 1e-6 ? 0.0022 : 0.0016 + 0.0014 * Math.sin(5 * a + phase) + 0.0009 * Math.sin(11 * a + phase * 2);
    p.setY(i, y - Math.max(0, jag));
  }
  g.computeVertexNormals();
  return g;
}

export function buildBrokenLink(lod: Lod, L = LINK_MODEL_LENGTH): AssetBuild {
  const d = DETAIL[lod];
  const half = L / 2 - CLEAR;
  const gap = 0.012;
  const parts: THREE.BufferGeometry[] = [];
  const rand = rng(7);
  const droop = 0.12;

  for (const s of [-1, 1] as const) {
    const len = half - gap;
    const dir: 1 | -1 = s === -1 ? 1 : -1; // each half points from its outer end toward the gap
    const piece = alongX(tornRod(0.0042, len, d, s === -1 ? 1 : 2), dir, droop);
    piece.translate(s * half, LINK_Y, 0);
    parts.push(paint(piece, PAL.white, { tint: 1, emissive: 0.1 }));

    const c = alongX(collar(d), 1);
    c.translate(s === -1 ? -half : half - 0.0072, LINK_Y, 0);
    parts.push(paint(c, PAL.dark));

    // Wire strands curling out of the torn end.
    const ang = dir === 1 ? -droop : Math.PI + droop;
    const tip = new THREE.Vector3(s * half + Math.cos(ang) * len, LINK_Y + Math.sin(ang) * len, 0);
    const fwd = new THREE.Vector3(Math.cos(ang), Math.sin(ang), 0);
    const strands = lod === 2 ? 2 : 3;
    for (let k = 0; k < strands; k++) {
      const side = new THREE.Vector3(0, (rand() - 0.5) * 0.006, (rand() - 0.5) * 0.01);
      const pts = [
        tip.clone().addScaledVector(fwd, -0.002),
        tip.clone().addScaledVector(fwd, 0.003).add(side.clone().multiplyScalar(0.4)),
        tip.clone().addScaledVector(fwd, 0.006).add(side),
        tip.clone().addScaledVector(fwd, 0.007).add(side.clone().multiplyScalar(1.6)).add(new THREE.Vector3(0, -0.002, 0)),
      ];
      parts.push(paint(tube(pts, 0.0006, { ...d, tube: Math.max(4, d.tube - 4) }, lod === 0 ? 16 : 8), PAL.copper, { emissive: 0.15, crease: false }));
    }
  }
  return single('brokenLink', finish(parts));
}
