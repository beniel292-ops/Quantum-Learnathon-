// Procedural modelling kit shared by every asset builder.
//
// Each part is painted with a vertex colour plus a "mask" attribute:
//   mask.x = emissive amount (0..1), the glow
//   mask.y = tint amount (0..1), how much the instance colour (setColorAt) applies
//   mask.z = group id (0..7), used to light parts separately (agent ring, button caps)
// Parts are creased (smooth shading, hard edges above CREASE_DEG kept), merged into
// one geometry and welded, so each asset is one mesh drawn with one material.
import * as THREE from 'three';
import { mergeGeometries, mergeVertices, toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export type Lod = 0 | 1 | 2;
export const LODS: readonly Lod[] = [0, 1, 2];

export interface Detail {
  radial: number; // segments around a lathe or cylinder
  curve: number; // segments per rounded corner / curve
  bevel: number; // bevel segments
  tube: number; // sides of a thin tube
  sphere: number; // icosahedron detail
}

export const DETAIL: Record<Lod, Detail> = {
  0: { radial: 20, curve: 4, bevel: 2, tube: 6, sphere: 2 },
  1: { radial: 20, curve: 3, bevel: 1, tube: 6, sphere: 1 },
  2: { radial: 12, curve: 2, bevel: 1, tube: 4, sphere: 1 },
};

export const PAL = {
  white: 0xf3f5f8,
  light: 0xc9d0d8,
  grey: 0x8a939e,
  steel: 0x5b6470,
  dark: 0x2b323c,
  darker: 0x1b2129,
  navy: 0x111827,
  face: 0x0e1622,
  gold: 0xd8a640,
  copper: 0xc47a45,
  cyan: 0x5ad2ff,
  teal: 0x39d6b5,
  red: 0xff5a4f,
  amber: 0xffb347,
  violet: 0x9b7dff,
} as const;

export const CREASE_DEG = 35;

/** Lighter detail for small parts (contacts, ribbons, ticks) where bevels are sub-millimetre. */
export function small(d: Detail): Detail {
  return { ...d, curve: Math.min(d.curve, 2), bevel: 1, tube: Math.min(d.tube, 5), radial: Math.max(8, Math.round(d.radial / 2)) };
}

export interface PaintOpts {
  emissive?: number;
  tint?: number;
  group?: number;
  crease?: number | false;
}

const tmpColor = new THREE.Color();

/** Colour one part and give it the mask attribute. Returns a non-indexed geometry. */
export function paint(g: THREE.BufferGeometry, color: number, o: PaintOpts = {}): THREE.BufferGeometry {
  let geo = g.index ? g.toNonIndexed() : g;
  for (const name of Object.keys(geo.attributes)) {
    if (name !== 'position' && name !== 'normal') geo.deleteAttribute(name);
  }
  if (o.crease !== false) {
    geo = toCreasedNormals(geo, THREE.MathUtils.degToRad(o.crease ?? CREASE_DEG));
  } else if (!geo.attributes.normal) {
    geo.computeVertexNormals();
  }
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  const mask = new Float32Array(n * 3);
  tmpColor.setHex(color); // sRGB hex -> linear working space
  for (let i = 0; i < n; i++) {
    col[i * 3] = tmpColor.r;
    col[i * 3 + 1] = tmpColor.g;
    col[i * 3 + 2] = tmpColor.b;
    mask[i * 3] = o.emissive ?? 0;
    mask[i * 3 + 1] = o.tint ?? 0;
    mask[i * 3 + 2] = o.group ?? 0;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('mask', new THREE.BufferAttribute(mask, 3));
  return geo;
}

/** Merge painted parts into one welded, indexed geometry. */
export function finish(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  if (!merged) throw new Error('mergeGeometries failed: parts have different attributes');
  const welded = mergeVertices(merged, 1e-5);
  welded.computeBoundingBox();
  welded.computeBoundingSphere();
  for (const p of parts) p.dispose();
  merged.dispose();
  return welded;
}

export function triCount(g: THREE.BufferGeometry): number {
  return g.index ? g.index.count / 3 : g.attributes.position.count / 3;
}

// ---------- 2D helpers ----------

/** Round every interior corner of a polyline with a quadratic curve. */
export function roundCorners(pts: THREE.Vector2[], radius: number, segs: number, closed = false): THREE.Vector2[] {
  const out: THREE.Vector2[] = [];
  const n = pts.length;
  for (let i = 0; i < n; i++) {
    const isEnd = !closed && (i === 0 || i === n - 1);
    const p = pts[i];
    if (isEnd || radius <= 0 || segs < 1) {
      out.push(p.clone());
      continue;
    }
    const a = pts[(i - 1 + n) % n];
    const b = pts[(i + 1) % n];
    const da = a.clone().sub(p);
    const db = b.clone().sub(p);
    const r = Math.min(radius, da.length() * 0.5, db.length() * 0.5);
    if (r < 1e-6) {
      out.push(p.clone());
      continue;
    }
    const p1 = p.clone().add(da.normalize().multiplyScalar(r));
    const p2 = p.clone().add(db.normalize().multiplyScalar(r));
    for (let s = 0; s <= segs; s++) {
      const t = s / segs;
      const u = 1 - t;
      out.push(new THREE.Vector2(
        u * u * p1.x + 2 * u * t * p.x + t * t * p2.x,
        u * u * p1.y + 2 * u * t * p.y + t * t * p2.y,
      ));
    }
  }
  return out;
}

/** Lathe from [radius, y] pairs (bottom to top), corners bevelled. */
export function lathe(profile: Array<[number, number]>, d: Detail, bevel = 0.0015, segments = d.radial): THREE.BufferGeometry {
  const pts = roundCorners(profile.map(([r, y]) => new THREE.Vector2(r, y)), bevel, d.bevel);
  return new THREE.LatheGeometry(pts, segments);
}

export function roundedRectShape(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  r = Math.min(r, w / 2, h / 2);
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x + w, y + h - r);
  s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
  s.lineTo(x + r, y + h);
  s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x, y + r);
  s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
  return s;
}

export function roundedRectPath(w: number, h: number, r: number): THREE.Path {
  const shape = roundedRectShape(w, h, r);
  const p = new THREE.Path();
  p.curves = shape.curves;
  p.currentPoint = shape.currentPoint;
  return p;
}

/**
 * Bevelled rounded slab. Extruded along +Z from z=0 to z=depth (bevel included),
 * centred on X/Y. Use .rotateX(-PI/2) to lie it flat with +Y up.
 */
export function slab(w: number, h: number, depth: number, r: number, bevel: number, d: Detail, hole?: THREE.Path): THREE.BufferGeometry {
  const shape = roundedRectShape(w - bevel * 2, h - bevel * 2, Math.max(r - bevel, 0.0005));
  if (hole) shape.holes.push(hole);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(depth - bevel * 2, 0.0001),
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: d.bevel,
    curveSegments: d.curve,
  });
  g.translate(0, 0, bevel);
  return g;
}

/** Flat slab lying on the XZ plane, bottom at y=0, top at y=height. */
export function flatSlab(w: number, dz: number, height: number, r: number, bevel: number, d: Detail): THREE.BufferGeometry {
  const g = slab(w, dz, height, r, bevel, d);
  g.rotateX(-Math.PI / 2);
  return g;
}

export function curveTube(curve: THREE.Curve<THREE.Vector3>, radius: number, segs: number, sides: number, closed = false): THREE.BufferGeometry {
  return new THREE.TubeGeometry(curve, segs, radius, sides, closed);
}

export function tube(points: THREE.Vector3[], radius: number, d: Detail, segs?: number, closed = false): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(points, closed, 'centripetal');
  return new THREE.TubeGeometry(curve, segs ?? Math.max(8, points.length * d.curve), radius, d.tube, closed);
}

/** Cylinder along +Y with bevelled ends, bottom at y=0. */
export function rod(r: number, h: number, d: Detail, bevel = 0.0006, segments = Math.max(8, d.radial / 2)): THREE.BufferGeometry {
  return lathe([[0, 0], [r, 0], [r, h], [0, h]], d, bevel, segments);
}

/** Cone arrow head pointing +Y, base at y=0. */
export function cone(r: number, h: number, d: Detail): THREE.BufferGeometry {
  return lathe([[0, 0], [r, 0], [0, h]], d, 0, Math.max(8, d.radial / 3));
}

export function sphere(r: number, d: Detail, detailOffset = 0): THREE.BufferGeometry {
  return new THREE.IcosahedronGeometry(r, Math.max(0, d.sphere + detailOffset));
}

export function torus(r: number, tubeR: number, d: Detail, arc = Math.PI * 2, tubular = d.radial): THREE.BufferGeometry {
  return new THREE.TorusGeometry(r, tubeR, d.tube, tubular, arc);
}

/** Deterministic pseudo-random numbers (for torn wire ends etc.). */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Move and rotate a geometry built along +Y so it starts at a and points towards b. */
export function alignY(g: THREE.BufferGeometry, a: THREE.Vector3, b: THREE.Vector3): THREE.BufferGeometry {
  const dir = b.clone().sub(a).normalize();
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  g.applyMatrix4(new THREE.Matrix4().compose(a, q, new THREE.Vector3(1, 1, 1)));
  return g;
}

/** An asset made of separately movable nodes (buttons, knobs). */
export interface AssetNode {
  name: string;
  geometry: THREE.BufferGeometry;
  position: [number, number, number];
}

export interface AssetBuild {
  nodes: AssetNode[];
}

export function single(name: string, geometry: THREE.BufferGeometry): AssetBuild {
  return { nodes: [{ name, geometry, position: [0, 0, 0] }] };
}
