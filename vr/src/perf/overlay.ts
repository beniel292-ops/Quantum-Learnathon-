// Performance overlay: a panel above the controls (world-locked, never head-locked)
// showing live frames per second against the target refresh rate, draw calls,
// triangles, CPU time per frame, a frame-time graph of the last 60 frames, and a switch
// between optimized and naive rendering. All values come from PerfMeter on this device.
// Numbers change twice a second (no flicker); the graph moves every frame.
import * as THREE from 'three';
import type { Text } from 'troika-three-text';
import { PANEL_TEXT_Z, PILL_SIZE, buildBar, buildPanel, buildPill } from '../models/panels';
import { PERF_PANEL } from '../layout';
import { makeText, makeTextGroup, setText } from '../text';
import { InstanceSet, S, assetMesh, material, type RenderMode } from '../views/common';
import { rectTest, type Interaction } from '../input/interaction';
import { HISTORY, type PerfMeter } from './meter';

const GOOD = new THREE.Color(0x3ccf7a);
const WARN = new THREE.Color(0xf0b43c);
const BAD = new THREE.Color(0xf0604e);
const LINE = new THREE.Color(0x8fb4d6);
const OPT = 0x2b8a9e;
const NAIVE = 0xb5483f;

const GRAPH_W = 0.34;
const GRAPH_H = 0.05;
const GRAPH_Y = -0.072;
export const SWITCH_Y = -0.122;

export interface OverlayHost {
  readonly mode: RenderMode;
  readonly targetHz: number;
  readonly presenting: boolean;
  /** What is rendering: 'headset', 'emulator' (dev) or 'desktop'. */
  readonly device: string;
  setMode(m: RenderMode): void;
}

function fmtInt(n: number): string {
  // Thousands with a thin separator, no locale lookup.
  const s = String(Math.round(n));
  return s.length > 3 ? `${s.slice(0, -3)},${s.slice(-3)}` : s;
}

export class PerfOverlay {
  readonly group = new THREE.Group();
  private bars: InstanceSet;
  private pill: InstanceSet;
  private fps: Text;
  private target: Text;
  private stats: Text;
  private switchLabel: Text;
  private rev = -1;
  private hovered = false;
  private c = new THREE.Color();

  constructor(private meter: PerfMeter, private host: OverlayHost, interaction: Interaction, naive: boolean) {
    const P = PERF_PANEL;
    this.group.position.set(P.pos[0], P.pos[1], P.pos[2]);
    this.group.rotation.y = P.yaw;
    this.group.add(assetMesh((l) => buildPanel(l, P.w, P.h, 'perf'), material('perf'), naive));

    this.bars = new InstanceSet(buildBar(), HISTORY + 1, naive, 'perf-bars', { roughness: 1 });
    this.bars.object.position.set(0, GRAPH_Y - GRAPH_H / 2, 0.006);
    this.pill = new InstanceSet(buildPill(0).nodes[0].geometry, 1, naive, 'perf-switch', { roughness: 0.4 });
    this.pill.object.position.set(0, SWITCH_Y, 0.004);
    const { m, q, p, s } = S;
    m.compose(p.set(0, 0, 0), q.identity(), s.setScalar(1));
    this.pill.setMatrixAt(0, m);
    this.pill.count = 1;
    this.group.add(this.bars.object, this.pill.object);

    const texts = makeTextGroup(!naive);
    texts.position.z = PANEL_TEXT_Z + 0.004;
    this.group.add(texts);
    const title = makeText('Performance', { size: 0.022, bold: true });
    title.position.set(0, P.h / 2 - 0.035, 0);
    texts.add(title);
    this.fps = makeText('—', { size: 0.05, bold: true, anchorX: 'right' });
    this.fps.position.set(-0.035, 0.05, 0);
    texts.add(this.fps);
    const unit = makeText('fps', { size: 0.018, color: 0xa9b8c9, anchorX: 'left' });
    unit.position.set(-0.03, 0.04, 0);
    texts.add(unit);
    this.target = makeText('', { size: 0.014, color: 0xa9b8c9, anchorX: 'center' });
    this.target.position.set(-0.09, 0.004, 0);
    texts.add(this.target);
    this.stats = makeText('', { size: 0.016, color: 0xe8eef7, anchorX: 'left', anchorY: 'middle' });
    this.stats.lineHeight = 1.35;
    this.stats.position.set(0.02, 0.03, 0);
    texts.add(this.stats);
    this.switchLabel = makeText('', { size: 0.019, bold: true, color: 0xffffff });
    this.switchLabel.position.set(0, SWITCH_Y, 0.004);
    texts.add(this.switchLabel);

    const hit = new THREE.Object3D();
    hit.position.set(0, SWITCH_Y, 0.008);
    this.group.add(hit);
    const hw = PILL_SIZE.w / 2, hh = PILL_SIZE.h / 2;
    interaction.add({
      name: 'perf-switch',
      enabled: () => this.group.visible,
      test: rectTest(hit, -hw, hw, -hh, hh),
      hover: (on) => {
        this.hovered = on;
        this.refreshSwitch();
      },
      press: () => this.host.setMode(this.host.mode === 'naive' ? 'optimized' : 'naive'),
    });
    this.refreshSwitch();
    this.refreshText();
  }

  private refreshSwitch(): void {
    const naive = this.host.mode === 'naive';
    setText(this.switchLabel, naive ? 'Naive  ·  switch to optimized' : 'Optimized  ·  switch to naive');
    this.c.set(naive ? NAIVE : OPT);
    if (this.hovered) this.c.lerp(S.c2.setRGB(1, 1, 1), 0.25);
    this.pill.setColorAt(0, this.c);
    this.pill.commit();
  }

  private refreshText(): void {
    const mt = this.meter;
    const hz = this.host.targetHz;
    setText(this.fps, mt.fps > 0 ? String(Math.round(mt.fps)) : '—');
    this.fps.color = mt.fps <= 0 ? 0xe8eef7 : mt.fps >= hz * 0.95 ? GOOD.getHex() : mt.fps >= hz * 0.8 ? WARN.getHex() : BAD.getHex();
    setText(this.target, `target ${hz} Hz (${this.host.device})`);
    const eyes = this.host.presenting ? ' (both eyes)' : '';
    setText(
      this.stats,
      `Draw calls ${fmtInt(mt.calls)}${eyes}\nTriangles ${fmtInt(mt.tris)}\nCPU ${mt.fps > 0 ? mt.cpuMs.toFixed(1) : '—'} ms / frame\nSlowest ${mt.fps > 0 ? mt.worstMs.toFixed(1) : '—'} ms`,
    );
  }

  /** Per frame: the graph; the numbers only when the meter's window rolls over. */
  update(): void {
    const mt = this.meter;
    if (mt.revision !== this.rev) {
      this.rev = mt.revision;
      this.refreshText();
    }
    const budget = 1000 / this.host.targetHz;
    const { m, q, p, s } = S;
    const step = GRAPH_W / HISTORY;
    // Oldest on the left. Height: the frame budget is 60% of the graph, capped at full.
    for (let i = 0; i < HISTORY; i++) {
      const k = (mt.head + i) % HISTORY;
      const ms = mt.history[k];
      const h = Math.max(0.0008, Math.min(1, (ms / budget) * 0.6) * GRAPH_H);
      p.set(-GRAPH_W / 2 + step * (i + 0.5), 0, 0);
      m.compose(p, q.identity(), s.set(step * 0.7, h, 1));
      this.bars.setMatrixAt(i, m);
      this.bars.setColorAt(i, ms <= budget * 1.1 ? GOOD : ms <= budget * 1.5 ? WARN : BAD);
    }
    // The budget line.
    p.set(0, GRAPH_H * 0.6, 0.001);
    m.compose(p, q.identity(), s.set(GRAPH_W, 0.0012, 1));
    this.bars.setMatrixAt(HISTORY, m);
    this.bars.setColorAt(HISTORY, LINE);
    this.bars.count = HISTORY + 1;
    this.bars.commit();
  }
}
