// Qubit: layered bevelled base, gold ring and pins, stem, glowing core and two
// tilted orbit rings. The middle layer, core and orbit rings take the instance tint.
import * as THREE from 'three';
import { DETAIL, PAL, finish, lathe, paint, rod, single, sphere, torus, type AssetBuild, type Lod } from './kit';
import { QUBIT_CORE_Y } from '../layout';

export function buildQubit(lod: Lod): AssetBuild {
  const d = DETAIL[lod];
  const parts: THREE.BufferGeometry[] = [];
  const Y = QUBIT_CORE_Y;

  // Base layer 1: dark plinth.
  parts.push(paint(lathe([[0, 0], [0.033, 0], [0.033, 0.0048], [0.0295, 0.0066], [0, 0.0066]], d, 0.0011), PAL.dark));
  // Base layer 2: tinted band (shows the qubit's state colour).
  parts.push(paint(lathe([[0, 0.0066], [0.0272, 0.0066], [0.0272, 0.0108], [0.0232, 0.0126], [0, 0.0126]], d, 0.0009), PAL.white, { tint: 1, emissive: 0.12 }));
  // Base layer 3: steel cap and stem up to the core.
  parts.push(paint(lathe([[0, 0.0126], [0.0175, 0.0126], [0.0158, 0.0158], [0.0075, 0.0182], [0.0042, 0.0205], [0.0036, Y - 0.006], [0, Y - 0.006]], d, 0.0009), PAL.steel));

  // Gold ring around the base.
  const ring = torus(0.0287, 0.0015, { ...d, tube: Math.max(4, d.tube - 2) });
  ring.rotateX(Math.PI / 2);
  ring.translate(0, 0.0067, 0);
  parts.push(paint(ring, PAL.gold, { emissive: 0.05 }));

  // Gold pins around the plinth.
  const pinSegs = lod === 0 ? 8 : 6;
  const pins = lod === 2 ? 6 : 8;
  for (let i = 0; i < pins; i++) {
    const a = (i / pins) * Math.PI * 2 + Math.PI / pins;
    const pin = rod(0.0013, 0.0085, { ...d, bevel: 1 }, 0.0005, pinSegs);
    pin.translate(Math.cos(a) * 0.0312, 0.0012, Math.sin(a) * 0.0312);
    parts.push(paint(pin, PAL.gold));
  }

  // Collar holding the core.
  const collar = torus(0.0062, 0.0011, d, Math.PI * 2, Math.max(12, d.radial / 2));
  collar.rotateX(Math.PI / 2);
  collar.translate(0, Y - 0.0085, 0);
  parts.push(paint(collar, PAL.gold));

  // Glowing core.
  const core = sphere(0.0092, d);
  core.translate(0, Y, 0);
  parts.push(paint(core, PAL.white, { tint: 1, emissive: 1, crease: false }));

  // Two tilted orbit rings.
  const r1 = torus(0.0168, 0.00085, d, Math.PI * 2, Math.max(16, d.radial));
  r1.rotateX(Math.PI / 2 + 0.62);
  r1.translate(0, Y, 0);
  parts.push(paint(r1, PAL.white, { tint: 1, emissive: 0.55, crease: false }));
  const r2 = torus(0.0168, 0.00085, d, Math.PI * 2, Math.max(16, d.radial));
  r2.rotateX(Math.PI / 2 - 0.62);
  r2.rotateY(Math.PI / 2);
  r2.translate(0, Y, 0);
  parts.push(paint(r2, PAL.white, { tint: 1, emissive: 0.55, crease: false }));

  return single('qubit', finish(parts));
}
