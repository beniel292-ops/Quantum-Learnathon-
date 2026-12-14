// Route arc (one link span) and SWAP token.
import * as THREE from 'three';
import { DETAIL, PAL, cone, finish, lathe, paint, single, small, tube, torus, alignY, type AssetBuild, type Lod } from './kit';

/**
 * Route arc: a smooth tube from x=-0.5 to x=+0.5 (unit length, scaled by the link
 * length on X). It is modelled straight; the arc material lifts it into a parabola
 * of per-instance height (attribute aHeight), using the arcT attribute (0..1).
 */
export function buildArc(lod: Lod): AssetBuild {
  const d = DETAIL[lod];
  const segs = lod === 0 ? 28 : lod === 1 ? 16 : 8;
  const g = new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(-0.5, 0, 0), new THREE.Vector3(0.5, 0, 0)), segs, 0.0026, Math.max(4, d.tube - 2), false);
  const geo = finish([paint(g, PAL.white, { tint: 1, emissive: 0.75, crease: false })]);
  const p = geo.attributes.position;
  const t = new Float32Array(p.count);
  for (let i = 0; i < p.count; i++) t[i] = THREE.MathUtils.clamp(p.getX(i) + 0.5, 0, 1);
  geo.setAttribute('arcT', new THREE.BufferAttribute(t, 1));
  return single('arc', geo);
}

/** SWAP token: a bevelled disc with two curved arrows chasing each other. */
export function buildToken(lod: Lod): AssetBuild {
  // Small and moving: one detail step lower than solid assets (triangle budget).
  const d = DETAIL[Math.min(2, lod + 1) as Lod];
  const parts: THREE.BufferGeometry[] = [];
  parts.push(paint(lathe([[0, 0], [0.0165, 0], [0.0175, 0.0018], [0.0168, 0.0042], [0.0148, 0.0052], [0, 0.0052]], d, 0.0007), PAL.white, { tint: 1, emissive: 0.25 }));
  const inlay = torus(0.0135, 0.0007, small(d), Math.PI * 2, d.radial);
  inlay.rotateX(Math.PI / 2);
  inlay.translate(0, 0.0053, 0);
  parts.push(paint(inlay, PAL.gold, { emissive: 0.1 }));

  const R = 0.0088;
  const y = 0.0062;
  const sweep = Math.PI - 0.85;
  const samples = lod === 0 ? 14 : lod === 1 ? 8 : 5;
  for (let k = 0; k < 2; k++) {
    const a0 = k * Math.PI + 0.3;
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= samples; i++) {
      const a = a0 + (sweep * i) / samples;
      pts.push(new THREE.Vector3(Math.cos(a) * R, y, -Math.sin(a) * R));
    }
    parts.push(paint(tube(pts, 0.0011, small(d), samples * 2), PAL.white, { emissive: 0.9, crease: false }));
    const aEnd = a0 + sweep;
    const end = new THREE.Vector3(Math.cos(aEnd) * R, y, -Math.sin(aEnd) * R);
    const tangent = new THREE.Vector3(-Math.sin(aEnd), 0, -Math.cos(aEnd));
    const head = alignY(cone(0.0026, 0.0048, small(d)), end, end.clone().add(tangent));
    parts.push(paint(head, PAL.white, { emissive: 0.9 }));
  }
  return single('token', finish(parts));
}
