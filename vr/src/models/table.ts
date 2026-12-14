// Round pedestal table: weighted foot, column with flare, bevelled top, thin glowing rim.
import * as THREE from 'three';
import { DETAIL, PAL, finish, lathe, paint, single, torus, type AssetBuild, type Lod } from './kit';
import { TABLE_RADIUS, TABLE_TOP_Y } from '../layout';

export function buildTable(lod: Lod): AssetBuild {
  const d = DETAIL[lod];
  const R = TABLE_RADIUS;
  const T = TABLE_TOP_Y;
  const big = d.radial * 2;
  const thin = { ...d, tube: Math.max(4, d.tube - 2) };
  const parts: THREE.BufferGeometry[] = [];

  // Foot: a low stepped disc.
  parts.push(paint(lathe([[0, 0], [0.25, 0], [0.25, 0.016], [0.215, 0.026], [0.07, 0.042], [0.05, 0.06], [0, 0.06]], d, 0.005, big), PAL.darker));
  // Foot trim ring.
  const trim = torus(0.232, 0.0028, thin, Math.PI * 2, big);
  trim.rotateX(Math.PI / 2);
  trim.translate(0, 0.02, 0);
  parts.push(paint(trim, PAL.steel));
  // Column with flare under the top.
  parts.push(paint(lathe([[0, 0.055], [0.04, 0.055], [0.04, T - 0.1], [0.052, T - 0.07], [0.13, T - 0.045], [0.13, T - 0.036], [0, T - 0.036]], d, 0.004), PAL.steel));
  // Column bands.
  for (const y of [0.18, T - 0.16]) {
    const band = lathe([[0.039, y - 0.006], [0.046, y - 0.006], [0.046, y + 0.006], [0.039, y + 0.006]], d, 0.0015);
    parts.push(paint(band, PAL.dark));
  }
  // Top: thick disc with bevelled edge.
  parts.push(paint(lathe([[0, T - 0.038], [R - 0.02, T - 0.038], [R - 0.004, T - 0.03], [R, T - 0.018], [R - 0.004, T - 0.006], [R - 0.014, T], [0, T]], d, 0.004, big), PAL.dark));
  // Glowing rim on the edge.
  const rim = torus(R + 0.0005, 0.0026, thin, Math.PI * 2, big * 2);
  rim.rotateX(Math.PI / 2);
  rim.translate(0, T - 0.018, 0);
  parts.push(paint(rim, PAL.cyan, { emissive: 1, crease: false }));
  // Faint inlay ring on the top surface.
  const inlay = torus(R - 0.035, 0.0012, { ...d, tube: 4 }, Math.PI * 2, big * 2);
  inlay.rotateX(Math.PI / 2);
  inlay.translate(0, T, 0);
  parts.push(paint(inlay, PAL.cyan, { emissive: 0.35, crease: false }));

  return single('table', finish(parts));
}
