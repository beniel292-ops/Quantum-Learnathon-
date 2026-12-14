// Agent loop ring: five separately lightable arc segments (Plan, Generate, Simulate,
// Analyze, Refine), a node disc before each segment and a direction arrow at its end.
// Lies in the XY plane facing +Z. Segment k uses material group k+1.
import * as THREE from 'three';
import { DETAIL, PAL, alignY, cone, finish, lathe, paint, single, small, torus, type AssetBuild, type Lod } from './kit';

export const RING_STAGES = ['Plan', 'Generate', 'Simulate', 'Analyze', 'Refine'] as const;
export const RING_GAP = 0.2;

/** Angle of the centre of segment k (clockwise from the top). */
export function segmentCentre(k: number): number {
  const step = (Math.PI * 2) / 5;
  return Math.PI / 2 - k * step - step / 2;
}

/** Angle of the node disc before segment k. */
export function nodeAngle(k: number): number {
  return Math.PI / 2 - k * ((Math.PI * 2) / 5);
}

export function buildRing(lod: Lod, R = 0.22): AssetBuild {
  const d = DETAIL[lod];
  const parts: THREE.BufferGeometry[] = [];
  const step = (Math.PI * 2) / 5;
  const arc = step - RING_GAP;

  // Structural back ring.
  const back = torus(R, 0.0028, small(d), Math.PI * 2, d.radial * 2);
  back.translate(0, 0, -0.012);
  parts.push(paint(back, PAL.steel));

  for (let k = 0; k < 5; k++) {
    const g = k + 1;
    const start = nodeAngle(k) - RING_GAP / 2; // segments run clockwise
    const seg = torus(R, 0.0075, d, arc, Math.max(12, Math.round(d.radial * 0.6)));
    seg.rotateZ(start - arc);
    parts.push(paint(seg, PAL.white, { emissive: 1, group: g, crease: false }));

    // Arrow at the clockwise end of the segment.
    const endA = start - arc;
    const end = new THREE.Vector3(Math.cos(endA) * R, Math.sin(endA) * R, 0);
    const tangent = new THREE.Vector3(Math.sin(endA), -Math.cos(endA), 0);
    const head = alignY(cone(0.0125, 0.022, d), end.clone().addScaledVector(tangent, -0.004), end.clone().add(tangent));
    parts.push(paint(head, PAL.white, { emissive: 1, group: g }));

    // Node disc in the gap before the segment.
    const na = nodeAngle(k);
    const disc = lathe([[0, 0], [0.019, 0], [0.019, 0.004], [0.016, 0.007], [0, 0.007]], d, 0.0012, Math.max(16, d.radial / 2));
    disc.rotateX(Math.PI / 2);
    disc.translate(Math.cos(na) * R, Math.sin(na) * R, -0.0035);
    parts.push(paint(disc, PAL.dark));
    const rim = torus(0.0185, 0.0013, small(d), Math.PI * 2, Math.max(16, d.radial / 2));
    rim.translate(Math.cos(na) * R, Math.sin(na) * R, 0.0015);
    parts.push(paint(rim, PAL.gold, { emissive: 0.1 }));
    const dot = lathe([[0, 0], [0.0085, 0], [0.0075, 0.002], [0, 0.0025]], small(d), 0.0006, Math.max(12, d.radial / 2));
    dot.rotateX(Math.PI / 2);
    dot.translate(Math.cos(na) * R, Math.sin(na) * R, 0.0035);
    parts.push(paint(dot, PAL.white, { emissive: 1, group: g }));
  }
  return single('ring', finish(parts));
}
