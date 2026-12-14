// Panels around the board: scoreboard (with the re-route row and certificate text),
// explanation, status pills, agent loop ring, and the message / no-route banners.
// Every number shown comes from the store; when a value is missing it shows "—".
import * as THREE from 'three';
import type { Text } from 'troika-three-text';
import { EXPLAIN_SIZE, PANEL_TEXT_Z, PILL_SIZE, SCOREBOARD_SIZE, buildPanel, buildPill } from '../models/panels';
import { RING_STAGES, buildRing, nodeAngle } from '../models/ring';
import { EXPLAIN, RING, SCOREBOARD, STATUS, TABLE_Z } from '../layout';
import { fmt } from '../protocol/parse';
import { STAGES, type SceneStore, type Score } from '../store/store';
import { makeText, makeTextGroup, setText } from '../text';
import { InstanceSet, S, assetMesh, material, smooth, type FrameInfo } from './common';
import type { AssetMaterial } from '../models/material';
import type { TwinEdit } from '../protocol/types';

const OURS = 0x7fe3ff;
const BASE = 0xc3ccd8;
const DIM = 0x8ea0b4;
const TEMPLATE_NAME: Record<string, string> = { ghz: 'GHZ', qft: 'QFT', qaoa: 'QAOA', bv: 'Bernstein-Vazirani', optimal: 'Known-optimal test' };

function placePanel(obj: THREE.Object3D, pos: readonly [number, number, number], yaw: number): void {
  obj.position.set(pos[0], pos[1], pos[2]);
  obj.rotation.y = yaw;
}

function editName(e: TwinEdit): string {
  const t = e.target;
  const what = 'qubit' in t ? `qubit ${t.qubit}` : `link ${t.a}-${t.b}`;
  switch (e.op) {
    case 'cut_link':
      return `cut ${what}`;
    case 'restore':
      return `restore ${what}`;
    case 'set_link_err':
    case 'set_qubit_err':
      return `error change on ${what}`;
    default:
      return what;
  }
}

function pctOrDash(v: number | undefined, digits = 1): string {
  return v === undefined || !Number.isFinite(v) ? '—' : `${(v * 100).toFixed(digits)}%`;
}

// ---------------------------------------------------------------- scoreboard

const ROWS: Array<{ label: string; get: (s: Score) => string }> = [
  { label: 'SWAPs', get: (s) => fmt(s.swaps) },
  { label: 'CX gates', get: (s) => fmt(s.cx) },
  { label: 'Depth', get: (s) => fmt(s.depth) },
  { label: 'Success estimate', get: (s) => pctOrDash(s.success) },
  { label: 'Fidelity', get: (s) => fmt(s.fidelity, 3) },
  { label: 'Verified equivalent', get: (s) => (s.equivalent === undefined ? '—' : s.equivalent ? 'yes' : 'NO') },
];

export class ScoreboardView {
  readonly group = new THREE.Group();
  private texts: THREE.Object3D;
  private title: Text;
  private progress: Text;
  private cells: Text[][] = [];
  private cert: Text;
  private reroute: Text;
  private rev = -1;

  constructor(private store: SceneStore, naive: boolean) {
    placePanel(this.group, SCOREBOARD.pos, SCOREBOARD.yaw);
    const { w, h } = SCOREBOARD_SIZE;
    this.group.add(assetMesh((l) => buildPanel(l, w, h, 'scoreboard'), material('scoreboard'), naive));
    this.texts = makeTextGroup(!naive);
    this.texts.position.z = PANEL_TEXT_Z;
    this.group.add(this.texts);
    const L = -w / 2 + 0.035;
    this.title = makeText('Routing', { size: 0.03, bold: true, anchorX: 'left' });
    this.title.position.set(L, h / 2 - 0.045, 0);
    this.progress = makeText('', { size: 0.02, color: DIM, anchorX: 'right' });
    this.progress.position.set(w / 2 - 0.035, h / 2 - 0.045, 0);
    this.texts.add(this.title, this.progress);
    const colX = [L, 0.09, 0.25];
    const head = ['', 'Certified', 'LightSABRE'];
    const headColor = [DIM, OURS, BASE];
    const top = h / 2 - 0.095;
    for (let c = 1; c < 3; c++) {
      const t = makeText(head[c], { size: 0.022, bold: true, color: headColor[c] });
      t.position.set(colX[c], top, 0);
      this.texts.add(t);
    }
    ROWS.forEach((row, r) => {
      const y = top - 0.04 - r * 0.036;
      const label = makeText(row.label, { size: 0.024, color: DIM, anchorX: 'left' });
      label.position.set(colX[0], y, 0);
      const ours = makeText('—', { size: 0.026, bold: true, color: OURS });
      ours.position.set(colX[1], y, 0);
      const base = makeText('—', { size: 0.026, color: BASE });
      base.position.set(colX[2], y, 0);
      this.texts.add(label, ours, base);
      this.cells.push([ours, base]);
    });
    this.cert = makeText('', { size: 0.019, color: 0xffd98a, anchorX: 'left', anchorY: 'top', maxWidth: w - 0.07 });
    this.cert.position.set(L, -0.108, 0);
    this.reroute = makeText('', { size: 0.019, color: 0xbfe9ff, anchorX: 'left', anchorY: 'top', maxWidth: w - 0.07 });
    this.reroute.position.set(L, -0.163, 0);
    this.texts.add(this.cert, this.reroute);
  }

  update(): void {
    const r = this.store.rev;
    const key = r.run + r.score * 1e4 + r.progress * 1e8;
    if (key === this.rev) return;
    this.rev = key;
    const run = this.store.run;
    if (!run) {
      setText(this.title, 'Routing');
      setText(this.progress, 'press a circuit button');
      this.cells.forEach(([a, b]) => {
        setText(a, '—');
        setText(b, '—');
      });
      setText(this.cert, '');
      setText(this.reroute, this.rerouteText());
      return;
    }
    const n = run.params.n;
    const name = TEMPLATE_NAME[run.template ?? ''] ?? run.template ?? 'Circuit';
    setText(this.title, `${name}${typeof n === 'number' ? `-${n}` : ''}`);
    setText(
      this.progress,
      run.done
        ? `done${run.runId ? ` · ${run.runId}` : ''}`
        : `searching · ${fmt(run.nodes)} nodes · best ${fmt(run.best)}`,
    );
    ROWS.forEach((row, i) => {
      setText(this.cells[i][0], row.get(run.ours));
      setText(this.cells[i][1], row.get(run.baseline));
    });
    setText(this.cert, this.certText(run.ours));
    setText(this.reroute, this.rerouteText());
  }

  /** Certificate text from route.done's "guarantee" and lower bound. Nothing invented. */
  private certText(s: Score): string {
    if (s.feasible === false) return 'No route: the circuit does not fit on the connected qubits.';
    const parts: string[] = [];
    if (s.guarantee) {
      const g = s.guarantee;
      parts.push(`Certificate: ${g.mode ?? '—'}${g.delta !== undefined ? `, delta = ${g.delta}` : ''}`);
    }
    if (s.lowerBound !== undefined) {
      parts.push(`proven lower bound ${s.lowerBound} SWAP${s.lowerBound === 1 ? '' : 's'}`);
      if (s.swaps !== undefined && s.swaps === s.lowerBound) parts.push('route is optimal');
    }
    return parts.length ? parts.join(' · ') : s.swaps !== undefined ? 'Certificate: —' : '';
  }

  private rerouteText(): string {
    const rr = this.store.reroute;
    if (!rr) return '';
    const arrow = (a?: number, b?: number) => `${fmt(a)} to ${fmt(b)}`;
    const time = rr.ms !== undefined ? ` · re-routed in ${(rr.ms / 1000).toFixed(2)} s` : rr.done ? '' : ' · re-routing…';
    return `After ${editName(rr.edit)}: SWAPs ${arrow(rr.beforeOurs, rr.afterOurs)} (LightSABRE ${arrow(rr.beforeBaseline, rr.afterBaseline)})${time}`;
  }
}

// ---------------------------------------------------------------- explanation

export class ExplainView {
  readonly group = new THREE.Group();
  private body: Text;
  private rev = -1;

  constructor(private store: SceneStore, naive: boolean) {
    placePanel(this.group, EXPLAIN.pos, EXPLAIN.yaw);
    const { w, h } = EXPLAIN_SIZE;
    this.group.add(assetMesh((l) => buildPanel(l, w, h, 'explain'), material('explain'), naive));
    const texts = makeTextGroup(!naive);
    texts.position.z = PANEL_TEXT_Z;
    this.group.add(texts);
    const title = makeText('Why this route', { size: 0.026, bold: true, anchorX: 'left' });
    title.position.set(-w / 2 + 0.035, h / 2 - 0.04, 0);
    this.body = makeText('—', { size: 0.019, anchorX: 'left', anchorY: 'top', maxWidth: w - 0.07 });
    this.body.lineHeight = 1.25;
    this.body.position.set(-w / 2 + 0.035, h / 2 - 0.07, 0);
    texts.add(title, this.body);
  }

  update(): void {
    if (this.store.rev.explain === this.rev) return;
    this.rev = this.store.rev.explain;
    const s = this.store.explanation;
    setText(this.body, s.length ? s.map((x) => `\u2022 ${x}`).join('\n') : '—');
  }
}

// ---------------------------------------------------------------- status pills

const PILL_COLORS = {
  live: new THREE.Color(0x2fbf71),
  mock: new THREE.Color(0x3d8bfd),
  wait: new THREE.Color(0xe0a030),
  off: new THREE.Color(0xd9534f),
  proven: new THREE.Color(0x9b6bff),
  template: new THREE.Color(0x1fb5a8),
};

export class StatusView {
  readonly group = new THREE.Group();
  private pills: InstanceSet;
  private labels: Text[] = [];
  private rev = -1;
  /** Set by the app: true when the mock fixture is marked FAKE. */
  fakeData = false;

  constructor(private store: SceneStore, naive: boolean) {
    this.group.position.set(STATUS.pos[0], STATUS.pos[1], STATUS.pos[2]);
    this.pills = new InstanceSet(buildPill(0).nodes[0].geometry, 3, naive, 'status-pills', { roughness: 0.4 });
    this.group.add(this.pills.object);
    const texts = makeTextGroup(!naive);
    texts.position.z = PANEL_TEXT_Z;
    this.group.add(texts);
    for (let i = 0; i < 3; i++) {
      const t = makeText('', { size: 0.021, bold: true, color: 0xffffff });
      t.visible = false;
      this.labels.push(t);
      texts.add(t);
    }
  }

  update(): void {
    const r = this.store.rev;
    const key = r.status * 1e4 + r.conn;
    if (key === this.rev) return;
    this.rev = key;
    const st = this.store;
    const items: Array<[string, THREE.Color]> = [];
    switch (st.conn) {
      case 'live':
        items.push(['Live', PILL_COLORS.live]);
        break;
      case 'mock':
        items.push([this.fakeData ? 'Mock · FAKE data' : 'Mock replay', PILL_COLORS.mock]);
        break;
      case 'connecting':
        items.push(['Connecting…', PILL_COLORS.wait]);
        break;
      case 'reconnecting':
        items.push(['Reconnecting…', PILL_COLORS.wait]);
        break;
      default:
        items.push(['Offline', PILL_COLORS.off]);
    }
    if (st.modes.reconnecting && st.conn === 'live') items.push(['Backend reconnecting…', PILL_COLORS.wait]);
    if (st.provenOnly) items.push(['Proven-only mode', PILL_COLORS.proven]);
    if (st.usingTemplate) items.push(['Using template', PILL_COLORS.template]);
    const n = Math.min(3, items.length);
    const gap = PILL_SIZE.w + 0.03;
    const x0 = (-(n - 1) * gap) / 2;
    const { m, q, p, s } = S;
    for (let i = 0; i < 3; i++) {
      const t = this.labels[i];
      if (i < n) {
        p.set(x0 + i * gap, 0, 0);
        m.compose(p, q.identity(), s.setScalar(1));
        this.pills.setMatrixAt(i, m);
        this.pills.setColorAt(i, items[i][1]);
        t.position.set(x0 + i * gap, 0, 0);
        setText(t, items[i][0]);
        t.visible = true;
      } else {
        t.visible = false;
      }
    }
    this.pills.count = n;
    this.pills.commit();
  }
}

// ---------------------------------------------------------------- agent loop ring

export class RingView {
  readonly group = new THREE.Group();
  private mat: AssetMaterial;
  private glow = new Float32Array(5);
  private centre: Text;
  private sub: Text;
  private rev = -1;

  constructor(private store: SceneStore, naive: boolean) {
    this.group.position.set(RING.pos[0], RING.pos[1], RING.pos[2]);
    this.mat = material('ring', { glow: 1, roughness: 0.4 });
    this.group.add(assetMesh((l) => buildRing(l, RING.radius), this.mat, naive));
    const texts = makeTextGroup(!naive);
    texts.position.z = 0.01;
    this.group.add(texts);
    RING_STAGES.forEach((name, k) => {
      const a = nodeAngle(k);
      const r = RING.radius + 0.075;
      const t = makeText(name, { size: 0.026, bold: true, color: 0xd8e4f0 });
      t.position.set(Math.cos(a) * r, Math.sin(a) * r, 0);
      texts.add(t);
    });
    this.centre = makeText('Idle', { size: 0.036, bold: true });
    this.centre.position.set(0, 0.015, 0);
    this.sub = makeText('agent loop', { size: 0.018, color: DIM });
    this.sub.position.set(0, -0.03, 0);
    texts.add(this.centre, this.sub);
    for (let k = 0; k < 5; k++) this.mat.userData.groupGlow.value[k + 1] = 0.08;
  }

  update(f: FrameInfo): void {
    const stage = this.store.stage;
    if (this.store.rev.stage !== this.rev) {
      this.rev = this.store.rev.stage;
      setText(this.centre, stage >= 0 ? STAGES[stage] : 'Idle');
      setText(this.sub, stage >= 0 ? 'current stage' : 'agent loop');
    }
    // Ease glow (no flashing): current stage bright, earlier stages faint.
    const a = smooth(f.dt, 5);
    const gg = this.mat.userData.groupGlow.value;
    for (let k = 0; k < 5; k++) {
      const target = stage < 0 ? 0.08 : k === stage ? 2.4 : k < stage ? 0.45 : 0.08;
      this.glow[k] += (target - this.glow[k]) * a;
      gg[k + 1] = this.glow[k];
    }
  }
}

// ---------------------------------------------------------------- banners

export class BannerView {
  readonly group = new THREE.Group();
  private toast: Text;
  private noRoute: Text;
  private msgRev = -1;
  private routeRev = -1;
  private shownAt = -1e9;

  constructor(private store: SceneStore, naive: boolean) {
    const texts = makeTextGroup(!naive);
    this.group.add(texts);
    this.toast = makeText('', { size: 0.026, maxWidth: 0.8, anchorY: 'bottom' });
    this.toast.position.set(0, 1.075, TABLE_Z - 0.3);
    this.toast.outlineWidth = 0.002;
    this.toast.outlineColor = 0x000000;
    this.noRoute = makeText('', { size: 0.032, bold: true, color: 0xff6b5e, maxWidth: 0.85, anchorY: 'top' });
    this.noRoute.position.set(0, 1.055, TABLE_Z - 0.28);
    this.noRoute.outlineWidth = 0.0025;
    this.noRoute.outlineColor = 0x000000;
    texts.add(this.toast, this.noRoute);
  }

  update(f: FrameInfo): void {
    const st = this.store;
    if (st.rev.message !== this.msgRev) {
      this.msgRev = st.rev.message;
      if (st.message) {
        setText(this.toast, st.message.text);
        this.toast.color = st.message.kind === 'error' ? 0xff9b8f : 0xe8eef7;
        this.shownAt = f.now;
      }
    }
    this.toast.visible = f.now - this.shownAt < 6000;
    const key = st.rev.twin + st.rev.run * 1e5;
    if (key !== this.routeRev) {
      this.routeRev = key;
      const run = st.run;
      let reason = st.noRouteReason();
      if (!reason && run?.done && run.ours.feasible === false) reason = run.ours.reason ? `No route possible: ${run.ours.reason}` : 'No route possible on the current chip.';
      setText(this.noRoute, reason ? `${reason}\nRestore a link to route again.` : '');
      this.noRoute.visible = !!reason;
    }
  }
}
