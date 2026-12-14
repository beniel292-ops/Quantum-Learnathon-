// Controller ray: a tapered beam (1 m along -Z, scaled to the hit distance) and a
// cursor ring with a centre dot and four ticks, facing +Z.
import * as THREE from 'three';
import { DETAIL, PAL, finish, lathe, paint, sphere, torus, type AssetBuild, type Lod } from './kit';

export function buildBeam(lod: Lod): THREE.BufferGeometry {
  const d = DETAIL[lod];
  const g = lathe([[0, 0], [0.0021, 0], [0.0016, 0.05], [0.0007, 1], [0, 1]], d, 0, lod === 0 ? 12 : 8);
  g.rotateX(-Math.PI / 2); // +Y -> -Z
  return finish([paint(g, PAL.white, { tint: 1, emissive: 1, crease: false })]);
}

export function buildCursor(lod: Lod): THREE.BufferGeometry {
  const d = DETAIL[lod];
  const parts: THREE.BufferGeometry[] = [];
  parts.push(paint(torus(0.011, 0.0015, d, Math.PI * 2, Math.max(16, d.radial)), PAL.white, { tint: 1, emissive: 1, crease: false }));
  parts.push(paint(sphere(0.0026, d, -1), PAL.white, { tint: 1, emissive: 1, crease: false }));
  for (let k = 0; k < 4; k++) {
    const a = (k * Math.PI) / 2;
    const tick = new THREE.BoxGeometry(0.0016, 0.0045, 0.0016);
    tick.translate(0, 0.016, 0);
    tick.rotateZ(a);
    parts.push(paint(tick, PAL.white, { tint: 1, emissive: 1 }));
  }
  return finish(parts);
}

export function buildController(lod: Lod): AssetBuild {
  return {
    nodes: [
      { name: 'beam', geometry: buildBeam(lod), position: [0, 0, 0] },
      { name: 'cursor', geometry: buildCursor(lod), position: [0, 0, -0.5] },
    ],
  };
}

/**
 * One bone of a tracked hand: a rounded, slightly tapered capsule of radius 1 along +Y
 * from y = 0 to y = 1, sized per instance (radius from the joint, length from the
 * joint gap). 24 bones per hand draw a hand skeleton in one instanced draw call.
 */
export function buildHandBone(lod: Lod): THREE.BufferGeometry {
  const seg = lod === 0 ? 6 : lod === 1 ? 5 : 4;
  const prof: Array<[number, number]> = [[0, -0.16], [0.85, 0.02], [0.95, 0.5], [0.66, 1.04], [0, 1.15]];
  const g = new THREE.LatheGeometry(prof.map(([x, y]) => new THREE.Vector2(x, y)), seg);
  return finish([paint(g, PAL.white, { tint: 1, crease: false })]);
}

export function buildHand(lod: Lod): AssetBuild {
  return { nodes: [{ name: 'bone', geometry: buildHandBone(lod), position: [0, 0, 0] }] };
}
