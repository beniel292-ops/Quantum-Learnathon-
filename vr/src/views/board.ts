// Chip board: table, board, qubits and links drawn from store.view (the twin with
// pending local edits on top). Links are coloured green -> red by cx_err. A cut link
// turns red, drops out over ~300 ms and is replaced by the broken-link model in grey.
// Labels (qubit ids, link errors) show only within arm's reach.
import * as THREE from 'three';
import type { Text } from 'troika-three-text';
import { buildTable } from '../models/table';
import { buildBoard } from '../models/board';
import { buildQubit } from '../models/qubit';
import { LINK_MODEL_LENGTH, buildBrokenLink, buildLink } from '../models/link';
import { boardLayout } from '../models/index';
import { BOARD_SIZE, BOARD_SURFACE_Y, TABLE_TOP_Y, TABLE_Z } from '../layout';
import type { SceneStore } from '../store/store';
import type { Twin } from '../protocol/types';
import { makeText, makeTextGroup, setText } from '../text';
import { CUT_GREY, CUT_RED, InstanceSet, S, assetMesh, errColor, material, pct, qubitColor, type FrameInfo } from './common';

const MAX_QUBITS = 32;
const MAX_LINKS = 64;
const CUT_SECONDS = 0.3;
const REACH = 0.85;
const HIGHLIGHT = new THREE.Color(1, 1, 1);

export class BoardView {
  readonly group = new THREE.Group();
  /** World Y of the board surface. */
  readonly surfaceY = TABLE_TOP_Y + BOARD_SURFACE_Y;

  private qubits: InstanceSet;
  private links: InstanceSet;
  private broken: InstanceSet;
  private boardMesh?: THREE.Mesh;
  private boardMat = material('board', { roughness: 0.55 });
  private layoutKey = '';
  private twinRev = -1;
  private texts: THREE.Object3D;
  private qLabels: Text[] = [];
  private lLabels: Text[] = [];
  private title: Text;

  /** Ids and positions (board-local x, z) of the current twin, for picking. */
  qubitIds: number[] = [];
  qubitPos = new Float32Array(MAX_QUBITS * 2);
  linkPairs: Array<[number, number]> = [];
  /** Per-link cut animation 0 (up) .. 1 (cut), and target. */
  private cutT = new Float32Array(MAX_LINKS);
  private cutTarget = new Float32Array(MAX_LINKS);
  private linkIdx: Int16Array = new Int16Array(MAX_LINKS * 2);
  private animating = true;

  hoverLink = -1;
  hoverQubit = -1;
  selectedLink = -1;
  selectedQubit = -1;
  private lastHL = '';

  constructor(private store: SceneStore, private naive: boolean) {
    this.group.name = 'board-view';
    this.group.position.set(0, 0, TABLE_Z);

    const table = assetMesh(buildTable, material('table', { roughness: 0.6 }), naive);
    this.group.add(table);

    const q = buildQubit(0).nodes[0].geometry;
    const l = buildLink(0).nodes[0].geometry;
    const b = buildBrokenLink(0).nodes[0].geometry;
    this.qubits = new InstanceSet(q, MAX_QUBITS, naive, 'qubits', { roughness: 0.4 });
    this.links = new InstanceSet(l, MAX_LINKS, naive, 'links', { roughness: 0.45 });
    this.broken = new InstanceSet(b, MAX_LINKS, naive, 'broken-links', { roughness: 0.6 });
    for (const set of [this.qubits, this.links, this.broken]) {
      set.object.position.y = this.surfaceY;
      this.group.add(set.object);
    }

    this.texts = makeTextGroup(!naive);
    this.texts.position.y = this.surfaceY;
    this.group.add(this.texts);
    for (let i = 0; i < MAX_QUBITS; i++) {
      const t = makeText('', { size: 0.022, bold: true, color: 0xffffff });
      t.rotation.x = -0.55;
      t.visible = false;
      this.qLabels.push(t);
      this.texts.add(t);
    }
    for (let i = 0; i < MAX_LINKS; i++) {
      const t = makeText('', { size: 0.016, color: 0xdfe8f2 });
      t.rotation.x = -1.0;
      t.visible = false;
      this.lLabels.push(t);
      this.texts.add(t);
    }
    this.title = makeText('Waiting for the chip twin…', { size: 0.02, color: 0xa9b8c9 });
    this.title.rotation.x = -0.9;
    this.title.position.set(0, 0.004, BOARD_SIZE / 2 + 0.035);
    this.texts.add(this.title);
  }

  /** World position of qubit index i into out. */
  qubitWorld(i: number, out: THREE.Vector3): THREE.Vector3 {
    return out.set(this.qubitPos[i * 2], this.surfaceY + 0.034, this.qubitPos[i * 2 + 1] + TABLE_Z);
  }

  /** World endpoints of link index i. */
  linkWorld(i: number, a: THREE.Vector3, b: THREE.Vector3): void {
    const ia = this.linkIdx[i * 2];
    const ib = this.linkIdx[i * 2 + 1];
    a.set(this.qubitPos[ia * 2], this.surfaceY + 0.009, this.qubitPos[ia * 2 + 1] + TABLE_Z);
    b.set(this.qubitPos[ib * 2], this.surfaceY + 0.009, this.qubitPos[ib * 2 + 1] + TABLE_Z);
  }

  /** Index of a qubit id in the current layout, or -1. */
  indexOfQubit(id: number): number {
    return this.qubitIds.indexOf(id);
  }

  linkIndexOf(a: number, b: number): number {
    for (let i = 0; i < this.linkPairs.length; i++) {
      const p = this.linkPairs[i];
      if ((p[0] === a && p[1] === b) || (p[0] === b && p[1] === a)) return i;
    }
    return -1;
  }

  update(f: FrameInfo): void {
    const twin = this.store.view;
    if (this.store.rev.twin !== this.twinRev) {
      this.twinRev = this.store.rev.twin;
      this.onTwin(twin);
    }
    if (!twin) return;
    // Cut / restore animation.
    let moving = false;
    const step = f.dt / CUT_SECONDS;
    for (let i = 0; i < this.linkPairs.length; i++) {
      const t = this.cutT[i];
      const g = this.cutTarget[i];
      if (t !== g) {
        this.cutT[i] = g > t ? Math.min(g, t + step) : Math.max(g, t - step);
        moving = true;
      }
    }
    const hl = `${this.hoverLink},${this.hoverQubit},${this.selectedLink},${this.selectedQubit}`;
    if (moving || this.animating || hl !== this.lastHL) {
      this.lastHL = hl;
      this.animating = moving;
      this.writeInstances(twin);
    }
    this.updateLabels(f);
  }

  private onTwin(twin: Twin | undefined): void {
    if (!twin) {
      this.qubits.count = 0;
      this.links.count = 0;
      this.broken.count = 0;
      setText(this.title, 'Waiting for the chip twin…');
      return;
    }
    const qs = twin.qubits.slice(0, MAX_QUBITS);
    const ls = twin.links.slice(0, MAX_LINKS);
    const key = qs.map((q) => `${q.id}:${q.pos[0]},${q.pos[1]}`).join(';') + '|' + ls.map((l) => `${l.a}-${l.b}`).join(';');
    if (key !== this.layoutKey) {
      this.layoutKey = key;
      this.qubitIds = qs.map((q) => q.id);
      const layout = boardLayout(qs, ls, this.qubitIds);
      layout.qubits.forEach(([x, z], i) => {
        this.qubitPos[i * 2] = x;
        this.qubitPos[i * 2 + 1] = z;
      });
      this.linkPairs = ls.map((l) => [l.a, l.b]);
      ls.forEach((l, i) => {
        this.linkIdx[i * 2] = this.qubitIds.indexOf(l.a);
        this.linkIdx[i * 2 + 1] = this.qubitIds.indexOf(l.b);
        this.cutT[i] = l.up ? 0 : 1; // no animation on a new layout
      });
      if (this.boardMesh) {
        this.group.remove(this.boardMesh);
        this.boardMesh.geometry.dispose();
      }
      this.boardMesh = new THREE.Mesh(buildBoard(0, layout).nodes[0].geometry, this.boardMat);
      this.boardMesh.position.y = TABLE_TOP_Y;
      this.boardMesh.castShadow = this.naive;
      this.boardMesh.receiveShadow = this.naive;
      this.group.add(this.boardMesh);
      this.qubits.count = qs.length;
      this.links.count = ls.length;
      this.broken.count = ls.length;
    }
    ls.forEach((l, i) => {
      this.cutTarget[i] = l.up ? 0 : 1;
    });
    setText(this.title, `Chip ${twin.twin_id} · version ${Number.isFinite(twin.version) ? twin.version : '—'}${this.store.pending.length ? ' · edit pending' : ''}`);
    this.animating = true;
    this.refreshLabels(twin);
    this.writeInstances(twin);
  }

  private writeInstances(twin: Twin): void {
    const { m, q, p, s, c } = S;
    const qs = twin.qubits;
    for (let i = 0; i < this.qubitIds.length; i++) {
      p.set(this.qubitPos[i * 2], 0, this.qubitPos[i * 2 + 1]);
      const hot = i === this.hoverQubit || i === this.selectedQubit;
      s.setScalar(hot ? 1.12 : 1);
      m.compose(p, q.identity(), s);
      this.qubits.setMatrixAt(i, m);
      qubitColor(qs[i]?.readout_err, c);
      if (hot) c.lerp(HIGHLIGHT, 0.35);
      this.qubits.setColorAt(i, c);
    }
    for (let i = 0; i < this.linkPairs.length; i++) {
      const ia = this.linkIdx[i * 2];
      const ib = this.linkIdx[i * 2 + 1];
      if (ia < 0 || ib < 0) {
        m.makeScale(0, 0, 0);
        this.links.setMatrixAt(i, m);
        this.broken.setMatrixAt(i, m);
        continue;
      }
      const ax = this.qubitPos[ia * 2], az = this.qubitPos[ia * 2 + 1];
      const bx = this.qubitPos[ib * 2], bz = this.qubitPos[ib * 2 + 1];
      const dx = bx - ax, dz = bz - az;
      const len = Math.hypot(dx, dz);
      p.set((ax + bx) / 2, 0, (az + bz) / 2);
      S.e.set(0, -Math.atan2(dz, dx), 0);
      q.setFromEuler(S.e);
      const t = this.cutT[i];
      const drop = THREE.MathUtils.smoothstep(t, 0.35, 1);
      const hot = i === this.hoverLink || i === this.selectedLink;
      // Intact link: tints red as the cut starts, then thins out.
      s.set(len / LINK_MODEL_LENGTH, 1 - drop, 1 - drop);
      if (hot) s.y = s.z = s.y * 1.25;
      m.compose(p, q, s);
      this.links.setMatrixAt(i, m);
      errColor(twin.links[i]?.cx_err, c);
      c.lerp(CUT_RED, Math.min(1, t * 3));
      if (hot) c.lerp(HIGHLIGHT, 0.35);
      this.links.setColorAt(i, c);
      // Broken link grows in, dark grey.
      s.set(len / LINK_MODEL_LENGTH, drop, drop);
      m.compose(p, q, s);
      this.broken.setMatrixAt(i, m);
      S.c2.copy(CUT_GREY);
      if (hot) S.c2.lerp(HIGHLIGHT, 0.3);
      this.broken.setColorAt(i, S.c2);
    }
    this.qubits.commit();
    this.links.commit();
    this.broken.commit();
  }

  /** Label text and placement: only when the twin changes. */
  private refreshLabels(twin: Twin): void {
    for (let i = 0; i < MAX_QUBITS; i++) {
      const t = this.qLabels[i];
      if (i >= this.qubitIds.length) continue;
      t.position.set(this.qubitPos[i * 2], 0.075, this.qubitPos[i * 2 + 1]);
      setText(t, `Q${this.qubitIds[i]}`);
    }
    for (let i = 0; i < this.linkPairs.length && i < MAX_LINKS; i++) {
      const t = this.lLabels[i];
      const ia = this.linkIdx[i * 2], ib = this.linkIdx[i * 2 + 1];
      if (ia < 0 || ib < 0) continue;
      const x = (this.qubitPos[ia * 2] + this.qubitPos[ib * 2]) / 2;
      const z = (this.qubitPos[ia * 2 + 1] + this.qubitPos[ib * 2 + 1]) / 2;
      const link = twin.links[i];
      // Offset toward the user so the label does not sit inside the coupler.
      t.position.set(x, 0.03, z + 0.022);
      setText(t, link && !link.up ? 'cut' : pct(link?.cx_err));
    }
  }

  /** Per frame: only visibility (arm's reach), no allocation. */
  private updateLabels(f: FrameInfo): void {
    const v = S.v;
    for (let i = 0; i < MAX_QUBITS; i++) {
      const t = this.qLabels[i];
      if (i >= this.qubitIds.length) {
        t.visible = false;
        continue;
      }
      v.set(t.position.x, this.surfaceY + t.position.y, t.position.z + TABLE_Z);
      t.visible = this.near(f, v, i === this.selectedQubit || i === this.hoverQubit);
    }
    for (let i = 0; i < MAX_LINKS; i++) {
      const t = this.lLabels[i];
      if (i >= this.linkPairs.length || this.linkIdx[i * 2] < 0 || this.linkIdx[i * 2 + 1] < 0) {
        t.visible = false;
        continue;
      }
      v.set(t.position.x, this.surfaceY + t.position.y, t.position.z + TABLE_Z);
      t.visible = this.near(f, v, i === this.selectedLink || i === this.hoverLink);
    }
  }

  private near(f: FrameInfo, world: THREE.Vector3, force: boolean): boolean {
    if (force || !f.reach) return true;
    return world.distanceTo(f.reach) < REACH;
  }
}
