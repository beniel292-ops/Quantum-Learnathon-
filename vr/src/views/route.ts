// Live search view. While the backend searches, each candidate route is drawn as
// arcs rising over the links it uses (better candidates rise higher and are brighter).
// Arcs ease between progress batches. When route.done arrives, the winning path
// settles down onto its links in gold and SWAP tokens hover over the swap links.
//
// Optimized: pooled InstancedMeshes, eased toward targets, nothing allocated per frame.
// Naive (perf baseline): every progress event creates new meshes and geometry.
import * as THREE from 'three';
import { buildArc, buildToken } from '../models/route';
import { TABLE_Z } from '../layout';
import type { SceneStore } from '../store/store';
import type { LinkPair } from '../protocol/types';
import type { BoardView } from './board';
import { InstanceSet, S, material, smooth, type FrameInfo } from './common';
import type { AssetMaterial } from '../models/material';

const MAX_ARCS = 40;
const MAX_TOKENS = 8;
const CORE_Y = 0.034;
const SETTLE_Y = 0.017;
const BEST = new THREE.Color(0x5ad2ff);
const WORST = new THREE.Color(0x8a6bff);
const WINNER = new THREE.Color(0xffcf5a);
const TOKEN = new THREE.Color(0xffa94d);

// Per-slot state layout (floats): ax az bx bz baseY height scale r g b
const F = 10;

export class RouteView {
  readonly group = new THREE.Group();
  private arcs?: InstanceSet;
  private heightAttr?: THREE.InstancedBufferAttribute;
  private tokens: InstanceSet;
  private cur = new Float32Array(MAX_ARCS * F);
  private tgt = new Float32Array(MAX_ARCS * F);
  private used = 0;
  private tokenPos = new Float32Array(MAX_TOKENS * 2);
  private tokenCount = 0;
  private tokenScale = 0;
  private spin = 0;
  private progressRev = -1;
  private runRev = -1;
  private twinRev = -1;
  // naive mode
  private naiveGroup?: THREE.Group;
  private naiveBase?: THREE.BufferGeometry;

  constructor(private store: SceneStore, private board: BoardView, private naive: boolean) {
    this.group.name = 'route-view';
    this.group.position.set(0, board.surfaceY, TABLE_Z);
    if (!naive) {
      const geo = buildArc(0).nodes[0].geometry.clone();
      this.heightAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_ARCS), 1);
      this.heightAttr.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aHeight', this.heightAttr);
      this.arcs = new InstanceSet(geo, MAX_ARCS, false, 'route-arcs', { arc: true, roughness: 0.35, glow: 1.4 });
      this.group.add(this.arcs.object);
    } else {
      this.naiveGroup = new THREE.Group();
      this.naiveBase = buildArc(0).nodes[0].geometry;
      this.group.add(this.naiveGroup);
    }
    this.tokens = new InstanceSet(buildToken(0).nodes[0].geometry, MAX_TOKENS, naive, 'swap-tokens', { roughness: 0.35 });
    this.group.add(this.tokens.object);
  }

  update(f: FrameInfo): void {
    const r = this.store.rev;
    const changed = r.progress !== this.progressRev || r.run !== this.runRev || r.twin !== this.twinRev;
    if (changed) {
      this.progressRev = r.progress;
      this.runRev = r.run;
      this.twinRev = r.twin;
      this.retarget();
    }
    if (this.naive) {
      if (changed) this.rebuildNaive();
    } else {
      this.ease(f.dt);
    }
    this.updateTokens(f.dt);
  }

  // ---------- targets ----------

  private setSlot(arr: Float32Array, i: number, pair: LinkPair, baseY: number, h: number, scale: number, c: THREE.Color): boolean {
    const ia = this.board.indexOfQubit(pair[0]);
    const ib = this.board.indexOfQubit(pair[1]);
    if (ia < 0 || ib < 0) return false;
    const pos = this.board.qubitPos;
    const o = i * F;
    arr[o] = pos[ia * 2];
    arr[o + 1] = pos[ia * 2 + 1];
    arr[o + 2] = pos[ib * 2];
    arr[o + 3] = pos[ib * 2 + 1];
    arr[o + 4] = baseY;
    arr[o + 5] = h;
    arr[o + 6] = scale;
    arr[o + 7] = c.r;
    arr[o + 8] = c.g;
    arr[o + 9] = c.b;
    return true;
  }

  private retarget(): void {
    const run = this.store.run;
    const tgt = this.tgt;
    let n = 0;
    this.tokenCount = 0;
    if (run && run.done && run.winner && run.winner.length > 0) {
      for (const pair of run.winner) {
        if (n >= MAX_ARCS) break;
        if (this.setSlot(tgt, n, pair, SETTLE_Y, 0.0, 1, WINNER)) n++;
      }
      for (const pair of run.swapLinks ?? []) {
        if (this.tokenCount >= MAX_TOKENS) break;
        const ia = this.board.indexOfQubit(pair[0]);
        const ib = this.board.indexOfQubit(pair[1]);
        if (ia < 0 || ib < 0) continue;
        const pos = this.board.qubitPos;
        this.tokenPos[this.tokenCount * 2] = (pos[ia * 2] + pos[ib * 2]) / 2;
        this.tokenPos[this.tokenCount * 2 + 1] = (pos[ia * 2 + 1] + pos[ib * 2 + 1]) / 2;
        this.tokenCount++;
      }
    } else if (run && run.candidates.length > 0) {
      const cands = run.candidates;
      let lo = Infinity, hi = -Infinity;
      for (const c of cands) {
        if (c.cost === undefined) continue;
        lo = Math.min(lo, c.cost);
        hi = Math.max(hi, c.cost);
      }
      const spread = hi > lo ? hi - lo : 1;
      for (let k = 0; k < cands.length && n < MAX_ARCS; k++) {
        const c = cands[k];
        // Rank by cost when known, else by order in the batch.
        const t = c.cost !== undefined && Number.isFinite(lo) ? (c.cost - lo) / spread : k / Math.max(1, cands.length - 1);
        const h = 0.035 + 0.1 * (1 - t) + 0.004 * (k % 3);
        S.c.copy(BEST).lerp(WORST, t);
        for (const pair of c.path) {
          if (n >= MAX_ARCS) break;
          if (this.setSlot(tgt, n, pair, CORE_Y, h, 1, S.c)) n++;
        }
      }
    }
    // Unused slots shrink away where they are.
    for (let i = n; i < MAX_ARCS; i++) {
      const o = i * F;
      tgt[o + 5] = 0;
      tgt[o + 6] = 0;
    }
    // New slots start at their target position (grow in place, no sliding across the board).
    const cur = this.cur;
    for (let i = 0; i < n; i++) {
      const o = i * F;
      if (cur[o + 6] < 0.02) {
        for (let k = 0; k < 5; k++) cur[o + k] = tgt[o + k];
        cur[o + 5] = 0;
        for (let k = 7; k < 10; k++) cur[o + k] = tgt[o + k];
      }
    }
    this.used = Math.max(n, this.used);
  }

  // ---------- optimized: ease and write instances ----------

  private ease(dt: number): void {
    const arcs = this.arcs!;
    const hAttr = this.heightAttr!;
    const a = smooth(dt, 9);
    const cur = this.cur, tgt = this.tgt;
    const { m, q, p, s, c } = S;
    let last = 0;
    for (let i = 0; i < this.used; i++) {
      const o = i * F;
      for (let k = 0; k < F; k++) cur[o + k] += (tgt[o + k] - cur[o + k]) * a;
      const sc = cur[o + 6];
      if (sc > 0.005) last = i + 1;
      const ax = cur[o], az = cur[o + 1], bx = cur[o + 2], bz = cur[o + 3];
      const dx = bx - ax, dz = bz - az;
      const len = Math.hypot(dx, dz);
      p.set((ax + bx) / 2, cur[o + 4], (az + bz) / 2);
      S.e.set(0, -Math.atan2(dz, dx), 0);
      q.setFromEuler(S.e);
      s.set(len * sc, sc, sc);
      m.compose(p, q, s);
      arcs.setMatrixAt(i, m);
      c.setRGB(cur[o + 7], cur[o + 8], cur[o + 9]);
      arcs.setColorAt(i, c);
      hAttr.setX(i, cur[o + 5] / Math.max(sc, 0.05));
    }
    this.used = last;
    arcs.count = last;
    hAttr.needsUpdate = last > 0;
    arcs.commit();
  }

  // ---------- naive: rebuild meshes on every event ----------

  private rebuildNaive(): void {
    const g = this.naiveGroup!;
    for (const child of g.children) {
      const mesh = child as THREE.Mesh;
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    g.clear();
    const tgt = this.tgt;
    for (let i = 0; i < MAX_ARCS; i++) {
      const o = i * F;
      if (tgt[o + 6] < 0.5) continue;
      const geo = this.naiveBase!.clone();
      const h = new Float32Array(geo.attributes.position.count).fill(tgt[o + 5]);
      geo.setAttribute('aHeight', new THREE.BufferAttribute(h, 1));
      const mat: AssetMaterial = material('route-arc-naive', { arc: true, roughness: 0.35, glow: 1.4 });
      mat.userData.tint.value.setRGB(tgt[o + 7], tgt[o + 8], tgt[o + 9]);
      const mesh = new THREE.Mesh(geo, mat);
      const ax = tgt[o], az = tgt[o + 1], bx = tgt[o + 2], bz = tgt[o + 3];
      mesh.position.set((ax + bx) / 2, tgt[o + 4], (az + bz) / 2);
      mesh.rotation.y = -Math.atan2(bz - az, bx - ax);
      mesh.scale.set(Math.hypot(bx - ax, bz - az), 1, 1);
      mesh.castShadow = true;
      g.add(mesh);
    }
  }

  // ---------- SWAP tokens ----------

  private updateTokens(dt: number): void {
    const target = this.tokenCount > 0 ? 1 : 0;
    this.tokenScale += (target - this.tokenScale) * smooth(dt, 6);
    this.spin = (this.spin + dt * 1.2) % (Math.PI * 2);
    const n = this.tokenScale > 0.01 ? Math.max(this.tokenCount, this.tokens.count) : 0;
    this.tokens.count = n;
    if (n === 0) return;
    const { m, q, p, s } = S;
    for (let i = 0; i < n; i++) {
      p.set(this.tokenPos[i * 2], 0.06 + 0.004 * Math.sin(this.spin * 2 + i), this.tokenPos[i * 2 + 1]);
      S.e.set(0.35, this.spin + i * 0.7, 0);
      q.setFromEuler(S.e);
      s.setScalar(i < this.tokenCount ? this.tokenScale * 1.6 : 0);
      m.compose(p, q, s);
      this.tokens.setMatrixAt(i, m);
      this.tokens.setColorAt(i, TOKEN);
    }
    this.tokens.commit();
  }
}
