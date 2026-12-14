// Link menu: framed panel with cut / restore / set-error buttons, a slider track and
// a knob. Faces +Z; buttons press along -Z and the knob slides along X, each on
// its own node.
import * as THREE from 'three';
import { DETAIL, PAL, finish, lathe, paint, slab, small, type AssetBuild, type Lod } from './kit';
import { panelParts } from './panels';

export const MENU_SIZE = { w: 0.27, h: 0.2 };
export const MENU_BUTTONS = [
  { name: 'cut', x: -0.083, color: 0xff6b5e, group: 1 },
  { name: 'restore', x: 0, color: 0x4fd8b0, group: 2 },
  { name: 'set', x: 0.083, color: 0xffbf5e, group: 3 },
] as const;
export const MENU_BUTTON_Y = 0.034;
export const MENU_TRACK_Y = -0.05;
export const MENU_TRACK_W = 0.2;
export const KNOB_GROUP = 4;

function menuButton(lod: Lod, color: number, group: number): THREE.BufferGeometry {
  const d = DETAIL[lod];
  return finish([paint(slab(0.074, 0.036, 0.011, 0.012, 0.0028, d), color, { emissive: 0.2, group })]);
}

function track(lod: Lod): THREE.BufferGeometry {
  const d = DETAIL[lod];
  const parts: THREE.BufferGeometry[] = [];
  parts.push(paint(slab(MENU_TRACK_W + 0.012, 0.012, 0.005, 0.006, 0.0015, d), PAL.darker));
  const inlay = slab(MENU_TRACK_W, 0.0036, 0.0062, 0.0018, 0.0005, d);
  parts.push(paint(inlay, PAL.gold, { emissive: 0.15 }));
  const ticks = lod === 2 ? 3 : 5;
  for (let i = 0; i < ticks; i++) {
    const t = slab(0.0018, 0.008, 0.004, 0.0008, 0.0003, { ...small(d), curve: 1 });
    t.translate(-MENU_TRACK_W / 2 + (MENU_TRACK_W * i) / (ticks - 1), -0.011, 0);
    parts.push(paint(t, PAL.light));
  }
  return finish(parts);
}

function knob(lod: Lod): THREE.BufferGeometry {
  const d = DETAIL[lod];
  const parts: THREE.BufferGeometry[] = [];
  const body = lathe([[0, 0], [0.0125, 0], [0.0125, 0.009], [0.0105, 0.0125], [0, 0.0135]], d, 0.0015);
  body.rotateX(Math.PI / 2);
  parts.push(paint(body, PAL.white, { tint: 1, emissive: 0.25, group: KNOB_GROUP }));
  const ridges = lod === 2 ? 6 : lod === 1 ? 8 : 12;
  for (let i = 0; i < ridges; i++) {
    const a = (i / ridges) * Math.PI * 2;
    const r = slab(0.0024, 0.0016, 0.007, 0.0006, 0, { ...small(d), curve: 1 });
    r.rotateZ(a);
    r.translate(Math.cos(a + Math.PI / 2) * 0.0128, Math.sin(a + Math.PI / 2) * 0.0128, 0.001);
    parts.push(paint(r, PAL.steel));
  }
  return finish(parts);
}

export function buildLinkMenu(lod: Lod): AssetBuild {
  // Flat panel: one detail step lower, like the other panels (models/panels.ts).
  const flat = DETAIL[Math.min(2, lod + 1) as Lod];
  return {
    nodes: [
      { name: 'panel', geometry: finish(panelParts(MENU_SIZE.w, MENU_SIZE.h, flat)), position: [0, 0, 0] },
      ...MENU_BUTTONS.map((b) => ({ name: b.name, geometry: menuButton(lod, b.color, b.group), position: [b.x, MENU_BUTTON_Y, 0.004] as [number, number, number] })),
      { name: 'track', geometry: track(lod), position: [0, MENU_TRACK_Y, 0.004] },
      { name: 'knob', geometry: knob(lod), position: [0, MENU_TRACK_Y, 0.008] },
    ],
  };
}
