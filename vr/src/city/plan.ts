// Deterministic layout of the city: buildings on a street grid, street lamps, car lanes.
// Pure data (no three.js objects), so the asset script can count triangles from it.
// Coordinates are metres in the city frame: x and z as in the scene, y = 0 at street level.
import { rng, type Lod } from '../models/kit';
import { BILLBOARD_BUILDING, BLOCK, ROAD, ROAD_X0, ROAD_Z0, ROOF, SIDEWALK, STREET_Y } from '../layout';
import type { Arch } from './models';

export interface Building {
  x: number;
  z: number;
  w: number;
  d: number;
  h: number;
  arch: Arch;
  lod: Lod;
  facade: number;
  neon: number;
  dist: number;
}

export interface Lamp {
  x: number;
  z: number;
  /** Rotation about Y so the arm (+X in the model) points at the road. */
  rot: number;
  lod: Lod;
}

export interface Lane {
  /** 0: car drives along X at z = coord; 1: along Z at x = coord. */
  axis: 0 | 1;
  coord: number;
  dir: 1 | -1;
}

export interface Car {
  lane: Lane;
  speed: number;
  phase: number;
  color: number;
}

/** Static LOD by distance from the user, who never moves. */
export const CITY_LOD_DIST: [number, number] = [80, 240];
/** No buildings beyond this radius; fog hides the edge. */
export const CITY_RADIUS = 600;
/** Street lamps (and their light pools on the road) only within this radius. */
export const LAMP_RADIUS = 150;
export const LAMP_SPACING = 30;
export const LAMP_OFFSET = 15;
/** Cars loop over this length along their lane. */
export const CAR_SPAN = 720;

const FACADES = [0x2a3a4e, 0x6b6b70, 0x6a4536, 0x7a6b56, 0x3f4d5e, 0x4a4d55, 0x22303f, 0x5e6670, 0x8a7a68];
const NEONS = [0x35d6ff, 0xff3fa8, 0xffb13b, 0x9b6bff, 0x2fe0b0, 0xff5a4f, 0x5a8cff];
const CAR_COLORS = [0xd8dde4, 0x1d2128, 0x8b1e24, 0x24467a, 0x6d737c, 0xc9a24a, 0x2e5a3c, 0xeeeeee];

/** Tall clusters that shape the skyline. */
const HOTSPOTS: Array<[number, number, number]> = [
  [-210, -330, 170],
  [250, -270, 140],
  [40, -540, 200],
  [-420, -120, 120],
  [430, 60, 110],
];

function lodFor(dist: number): Lod {
  return dist < CITY_LOD_DIST[0] ? 0 : dist < CITY_LOD_DIST[1] ? 1 : 2;
}

/** Road centre lines. */
export function roadZ(k: number): number {
  return ROAD_Z0 + k * BLOCK;
}
export function roadX(k: number): number {
  return ROAD_X0 + k * BLOCK;
}

const EDGE = ROAD / 2 + SIDEWALK;

export function buildingsPlan(): Building[] {
  const r = rng(20261214);
  const out: Building[] = [];
  const add = (x0: number, x1: number, z0: number, z1: number, h: number, arch: Arch) => {
    const x = (x0 + x1) / 2;
    const z = (z0 + z1) / 2;
    const dist = Math.hypot(x, z);
    out.push({
      x, z, w: x1 - x0, d: z1 - z0, h, arch, dist,
      lod: arch === 'plain' ? 2 : lodFor(dist),
      facade: FACADES[(r() * FACADES.length) | 0],
      neon: r() < 0.5 ? NEONS[(r() * NEONS.length) | 0] : 0x0b0d10,
    });
  };
  const n = Math.ceil(CITY_RADIUS / BLOCK) + 1;
  for (let kx = -n; kx < n; kx++) {
    for (let kz = -n; kz < n; kz++) {
      const bx0 = roadX(kx) + EDGE;
      const bx1 = roadX(kx + 1) - EDGE;
      const bz0 = roadZ(kz) + EDGE;
      const bz1 = roadZ(kz + 1) - EDGE;
      const cx = (bx0 + bx1) / 2;
      const cz = (bz0 + bz1) / 2;
      if (Math.hypot(cx, cz) > CITY_RADIUS) continue;

      // Our own block: our tower plus lower neighbours, so the view from the roof is open.
      if (bx0 <= 0 && bx1 >= 0 && bz0 <= 0 && bz1 >= 0) {
        add(ROOF.x0, ROOF.x1, ROOF.z0, ROOF.z1, -STREET_Y - 0.3, 'plain');
        add(bx0, ROOF.x0 - 1.5, bz0, bz1, 31, 'slab');
        add(ROOF.x1 + 1.5, bx1, bz0, bz1, 26, 'slab');
        add(ROOF.x0, ROOF.x1, ROOF.z1 + 1.5, bz1, 38, 'slab');
        continue;
      }
      // The billboard building across the street.
      const bb = BILLBOARD_BUILDING;
      if (bx0 <= bb.x && bx1 >= bb.x && bz0 <= bb.z && bz1 >= bb.z) {
        add(bb.x - bb.w / 2, bb.x + bb.w / 2, bb.z - bb.d / 2, bb.z + bb.d / 2, bb.h, 'slab');
        continue;
      }

      // Split the block into 1, 2 or 4 lots with alleys between them.
      const lots: Array<[number, number, number, number]> = [];
      const s = r();
      const gap = 2;
      const mx = bx0 + (bx1 - bx0) * (0.4 + r() * 0.2);
      const mz = bz0 + (bz1 - bz0) * (0.4 + r() * 0.2);
      if (s < 0.22) lots.push([bx0, bx1, bz0, bz1]);
      else if (s < 0.5) {
        if (r() < 0.5) lots.push([bx0, mx - gap / 2, bz0, bz1], [mx + gap / 2, bx1, bz0, bz1]);
        else lots.push([bx0, bx1, bz0, mz - gap / 2], [bx0, bx1, mz + gap / 2, bz1]);
      } else {
        lots.push([bx0, mx - gap / 2, bz0, mz - gap / 2], [mx + gap / 2, bx1, bz0, mz - gap / 2]);
        lots.push([bx0, mx - gap / 2, mz + gap / 2, bz1], [mx + gap / 2, bx1, mz + gap / 2, bz1]);
      }
      for (const [x0, x1, z0, z1] of lots) {
        const lx = (x0 + x1) / 2;
        const lz = (z0 + z1) / 2;
        let h = 14 + r() * 42;
        for (const [hx, hz, hh] of HOTSPOTS) {
          const f = Math.exp(-((lx - hx) ** 2 + (lz - hz) ** 2) / (2 * 110 * 110));
          h += f * hh * (0.45 + r() * 0.75);
        }
        // Keep the street right in front of the user from walling in the view.
        if (Math.hypot(lx, lz) < 90) h = Math.min(h, 52);
        const inset = 0.5 + r() * 1.8;
        const w = x1 - x0 - inset * 2;
        const d = z1 - z0 - inset * 2;
        const squareish = Math.abs(w - d) < 0.3 * Math.max(w, d);
        const arch: Arch = h > 95 ? (squareish && r() < 0.5 ? 'octagon' : 'tower') : h > 60 && r() < 0.4 ? 'tower' : 'slab';
        if (arch === 'octagon') {
          const s2 = Math.min(w, d);
          add(lx - s2 / 2, lx + s2 / 2, lz - s2 / 2, lz + s2 / 2, h, arch);
        } else add(x0 + inset, x1 - inset, z0 + inset, z1 - inset, h, arch);
      }
    }
  }
  // Near first, so the GPU rejects hidden pixels early (the user never moves).
  out.sort((a, b) => a.dist - b.dist);
  return out;
}

export function lampsPlan(): Lamp[] {
  const out: Lamp[] = [];
  const n = Math.ceil(LAMP_RADIUS / BLOCK) + 1;
  const side = ROAD / 2 + 0.6;
  const push = (x: number, z: number, rot: number) => {
    const dist = Math.hypot(x, z);
    if (dist <= LAMP_RADIUS) out.push({ x, z, rot, lod: dist < 35 ? 0 : dist < 90 ? 1 : 2 });
  };
  for (let k = -n; k <= n; k++) {
    for (let j = -n; j <= n; j++) {
      for (const o of [LAMP_OFFSET, LAMP_OFFSET + LAMP_SPACING]) {
        // Along X-roads: both sides, arm toward the road.
        push(roadX(j) + o, roadZ(k) + side, Math.PI / 2);
        push(roadX(j) + o, roadZ(k) - side, -Math.PI / 2);
        // Along Z-roads.
        push(roadX(k) + side, roadZ(j) + o, Math.PI);
        push(roadX(k) - side, roadZ(j) + o, 0);
      }
    }
  }
  return out;
}

export function carsPlan(): Car[] {
  const r = rng(77);
  const out: Car[] = [];
  const lim = 330;
  for (let k = -8; k <= 8; k++) {
    const lanes: Lane[] = [];
    const z = roadZ(k);
    const x = roadX(k);
    if (Math.abs(z) <= lim) lanes.push({ axis: 0, coord: z + 3.2, dir: -1 }, { axis: 0, coord: z - 3.2, dir: 1 });
    if (Math.abs(x) <= lim) lanes.push({ axis: 1, coord: x - 3.2, dir: 1 }, { axis: 1, coord: x + 3.2, dir: -1 });
    for (const lane of lanes) {
      const count = 3;
      const speed = 9 + r() * 6;
      for (let i = 0; i < count; i++) {
        out.push({ lane, speed: speed * (0.92 + r() * 0.16), phase: (i / count) * CAR_SPAN + r() * 60, color: CAR_COLORS[(r() * CAR_COLORS.length) | 0] });
      }
    }
  }
  return out;
}
