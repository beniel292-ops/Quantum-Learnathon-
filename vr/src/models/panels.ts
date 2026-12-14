// Framed panels (scoreboard, explanation, link menu body) and the status pill.
// Panels face +Z with the origin at their centre. The face is blank; all text is
// troika at runtime, placed at z = PANEL_TEXT_Z.
import * as THREE from 'three';
import { DETAIL, PAL, finish, paint, roundedRectPath, roundedRectShape, single, slab, type AssetBuild, type Detail, type Lod } from './kit';

export const PANEL_TEXT_Z = 0.007;

/**
 * Panels and pills are flat with rounded corners: one detail step lower than solid
 * assets looks the same at arm's length and keeps the scene under its triangle budget.
 */
const flat = (lod: Lod) => DETAIL[Math.min(2, lod + 1) as Lod];

export function panelParts(w: number, h: number, d: Detail, faceColor: number = PAL.face, faceTint = 0): THREE.BufferGeometry[] {
  const parts: THREE.BufferGeometry[] = [];
  const r = Math.min(0.026, h / 2);
  const back = slab(w - 0.004, h - 0.004, 0.009, r, 0.0025, d);
  back.translate(0, 0, -0.011);
  parts.push(paint(back, PAL.darker));

  const border = Math.min(0.012, h * 0.18);
  const hole = roundedRectPath(w - border * 2, h - border * 2, Math.max(r - border, 0.004));
  const frame = slab(w, h, 0.016, r, 0.0035, d, hole);
  frame.translate(0, 0, -0.004);
  parts.push(paint(frame, PAL.steel));

  const face = new THREE.ShapeGeometry(roundedRectShape(w - border * 2 + 0.002, h - border * 2 + 0.002, Math.max(r - border, 0.004)), d.curve);
  face.translate(0, 0, 0.0035);
  parts.push(paint(face, faceColor, { crease: false, tint: faceTint, emissive: faceTint ? 0.35 : 0 }));

  if (h > 0.1) {
    const accent = slab(w * 0.42, 0.0045, 0.003, 0.002, 0.0008, d);
    accent.translate(0, h / 2 - border / 2, 0.011);
    parts.push(paint(accent, PAL.cyan, { emissive: 1 }));
  }
  return parts;
}

export function buildPanel(lod: Lod, w: number, h: number, name = 'panel'): AssetBuild {
  return single(name, finish(panelParts(w, h, flat(lod))));
}

export const SCOREBOARD_SIZE = { w: 0.72, h: 0.46 };
export const EXPLAIN_SIZE = { w: 0.72, h: 0.3 };
export const PILL_SIZE = { w: 0.3, h: 0.062 };

/** Status pill: a capsule frame around a tinted face (the label colour comes from setColorAt). */
export function buildPill(lod: Lod): AssetBuild {
  const d = flat(lod);
  return single('pill', finish(panelParts(PILL_SIZE.w, PILL_SIZE.h, d, PAL.white, 1)));
}

/**
 * One bar of the overlay's frame-time graph: a flat, self-lit unit quad (x -0.5..0.5,
 * y 0..1) scaled and coloured per instance. 60 bars are one draw call (optimized mode).
 */
export function buildBar(): THREE.BufferGeometry {
  const g = new THREE.PlaneGeometry(1, 1);
  g.translate(0, 0.5, 0);
  return finish([paint(g, PAL.white, { tint: 1, emissive: 1, crease: false })]);
}
