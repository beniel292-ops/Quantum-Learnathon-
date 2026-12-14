// Shared bits for views: render mode, materials, LOD helper, instance sets, colour
// scales, and scratch objects so per-frame code never allocates.
import * as THREE from 'three';
import type { AssetBuild, Lod } from '../models/kit';
import { createAssetMaterial, type AssetMaterial, type AssetMaterialOptions } from '../models/material';

export type RenderMode = 'optimized' | 'naive';

/** Distances (m) at which an LOD switches to lod1 and lod2. */
export const LOD_DIST: [number, number] = [1.6, 3.2];

export function material(name: string, opts: AssetMaterialOptions = {}): AssetMaterial {
  return createAssetMaterial({ ...opts, name });
}

/** One mesh from a single-node asset: THREE.LOD in optimized mode, lod0 with shadows in naive mode. */
export function assetMesh(build: (lod: Lod) => AssetBuild, mat: THREE.Material, naive: boolean, node = 0): THREE.Object3D {
  if (naive) {
    const m = new THREE.Mesh(build(0).nodes[node].geometry, mat);
    m.castShadow = true;
    m.receiveShadow = true;
    return m;
  }
  const lod = new THREE.LOD();
  for (const l of [0, 1, 2] as Lod[]) {
    const m = new THREE.Mesh(build(l).nodes[node].geometry, mat);
    lod.addLevel(m, l === 0 ? 0 : LOD_DIST[l - 1]);
  }
  return lod;
}

/** Multi-node asset (buttons, menu, controller): one object per node at its position. */
export function assetNodes(build: AssetBuild, mat: THREE.Material, naive: boolean): Record<string, THREE.Mesh> {
  const out: Record<string, THREE.Mesh> = {};
  for (const n of build.nodes) {
    const m = new THREE.Mesh(n.geometry, mat);
    m.name = n.name;
    m.position.set(n.position[0], n.position[1], n.position[2]);
    m.castShadow = naive;
    m.receiveShadow = naive;
    out[n.name] = m;
  }
  return out;
}

/**
 * Many copies of one asset. Optimized: one InstancedMesh (one draw call), tinted with
 * setColorAt. Naive: one Mesh per copy with its own material (one draw call each).
 */
export class InstanceSet {
  readonly object: THREE.Object3D;
  private inst?: THREE.InstancedMesh;
  private meshes: THREE.Mesh[] = [];
  private mats: AssetMaterial[] = [];
  private dirty = false;

  constructor(
    geometry: THREE.BufferGeometry,
    readonly capacity: number,
    naive: boolean,
    name: string,
    matOpts: AssetMaterialOptions = {},
    perMeshGeometry?: () => THREE.BufferGeometry,
  ) {
    if (!naive) {
      const mat = material(name, matOpts);
      this.mats.push(mat);
      const im = new THREE.InstancedMesh(geometry, mat, capacity);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.setColorAt(0, new THREE.Color(1, 1, 1));
      im.instanceColor!.setUsage(THREE.DynamicDrawUsage);
      im.count = 0;
      im.visible = false;
      im.frustumCulled = false;
      im.name = name;
      this.inst = im;
      this.object = im;
    } else {
      const g = new THREE.Group();
      g.name = name;
      for (let i = 0; i < capacity; i++) {
        const mat = material(name, matOpts);
        this.mats.push(mat);
        const m = new THREE.Mesh(perMeshGeometry ? perMeshGeometry() : geometry, mat);
        m.castShadow = true;
        m.receiveShadow = true;
        m.visible = false;
        m.matrixAutoUpdate = false;
        this.meshes.push(m);
        g.add(m);
      }
      this.object = g;
    }
  }

  get instanced(): THREE.InstancedMesh | undefined {
    return this.inst;
  }

  /** Naive-mode meshes (empty when instanced). */
  get list(): readonly THREE.Mesh[] {
    return this.meshes;
  }

  get materials(): readonly AssetMaterial[] {
    return this.mats;
  }

  set count(n: number) {
    if (this.inst) {
      if (this.inst.count !== n) {
        this.inst.count = n;
        this.inst.visible = n > 0; // no empty draw call
        this.dirty = true;
      }
    } else {
      for (let i = 0; i < this.meshes.length; i++) this.meshes[i].visible = i < n;
    }
  }

  get count(): number {
    if (this.inst) return this.inst.count;
    let n = 0;
    for (const m of this.meshes) if (m.visible) n++;
    return n;
  }

  setMatrixAt(i: number, m: THREE.Matrix4): void {
    if (this.inst) {
      this.inst.setMatrixAt(i, m);
      this.dirty = true;
    } else {
      const mesh = this.meshes[i];
      mesh.matrix.copy(m);
      mesh.matrixWorldNeedsUpdate = true;
    }
  }

  setColorAt(i: number, c: THREE.Color): void {
    if (this.inst) {
      this.inst.setColorAt(i, c);
      this.dirty = true;
    } else {
      this.mats[i].userData.tint.value.copy(c);
    }
  }

  /** Upload changed instance data (once per frame, only if something changed). */
  commit(): void {
    if (!this.inst || !this.dirty) return;
    this.dirty = false;
    this.inst.instanceMatrix.needsUpdate = true;
    if (this.inst.instanceColor) this.inst.instanceColor.needsUpdate = true;
  }
}

// ---------- colour scales ----------

const GOOD = new THREE.Color(0x3ddc84);
const MID = new THREE.Color(0xffc24b);
const BAD = new THREE.Color(0xff4d4d);
const UNKNOWN = new THREE.Color(0x9aa3ad);
const LOG_LO = Math.log10(0.003);
const LOG_HI = Math.log10(0.03);

/** Two-qubit error (cx_err) to green -> amber -> red, log scale 0.3% .. 3%. */
export function errColor(err: number | undefined, out: THREE.Color): THREE.Color {
  if (err === undefined || !Number.isFinite(err)) return out.copy(UNKNOWN);
  const t = THREE.MathUtils.clamp((Math.log10(Math.max(err, 1e-6)) - LOG_LO) / (LOG_HI - LOG_LO), 0, 1);
  return t < 0.5 ? out.copy(GOOD).lerp(MID, t * 2) : out.copy(MID).lerp(BAD, (t - 0.5) * 2);
}

const Q_GOOD = new THREE.Color(0x8fe6ff);
const Q_BAD = new THREE.Color(0xff9a4a);
/** Readout error to qubit tint, cyan (1%) -> orange (5%). */
export function qubitColor(err: number | undefined, out: THREE.Color): THREE.Color {
  if (err === undefined || !Number.isFinite(err)) return out.copy(UNKNOWN);
  const t = THREE.MathUtils.clamp((err - 0.01) / 0.04, 0, 1);
  return out.copy(Q_GOOD).lerp(Q_BAD, t);
}

export const CUT_GREY = new THREE.Color(0x4a525c);
export const CUT_RED = new THREE.Color(0xff3b30);

// ---------- scratch (reuse, never allocate per frame) ----------
export const S = {
  m: new THREE.Matrix4(),
  q: new THREE.Quaternion(),
  p: new THREE.Vector3(),
  s: new THREE.Vector3(),
  v: new THREE.Vector3(),
  w: new THREE.Vector3(),
  c: new THREE.Color(),
  c2: new THREE.Color(),
  up: new THREE.Vector3(0, 1, 0),
  e: new THREE.Euler(),
};

/** Exponential smoothing factor for a time step (seconds). */
export function smooth(dt: number, rate = 10): number {
  return 1 - Math.exp(-dt * rate);
}

/** Percent text for an error rate, "—" when missing. */
export function pct(v: number | undefined, digits = 2): string {
  return v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(digits)}%`;
}

/** Common per-frame inputs for views. */
export interface FrameInfo {
  dt: number;
  now: number;
  /** World position used for "arm's reach" label culling, or null to show all. */
  reach: THREE.Vector3 | null;
}
