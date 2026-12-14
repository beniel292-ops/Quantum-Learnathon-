// Performance harness. Records every frame (frame interval, CPU time of the frame,
// draw calls, triangles) into preallocated typed arrays, and runs the same scripted
// GHZ-5 cut in optimized and naive mode. Results are exported as CSV + a frame-time
// chart (PNG) and a JSON summary: posted to the dev server (written to perf-logs/ on
// the laptop) and offered as downloads. Numbers shown come only from this log.
import type { RenderMode } from '../views/common';
import type { NetManager } from '../net/manager';
import type { SceneStore } from '../store/store';

const CAP = 40000;
const EV_NONE = 0;
const EV_CUT = 1;
const EV_TWIN = 2;
const EV_ROUTE = 3;
const EV_NAMES = ['', 'cut_sent', 'twin_updated', 'route_done'];

export interface ModeSummary {
  mode: RenderMode;
  frames: number;
  seconds: number;
  targetHz: number;
  avgFrameMs: number;
  p95FrameMs: number;
  maxFrameMs: number;
  avgCpuMs: number;
  droppedFrames: number;
  droppedDuringCut: number;
  maxDrawCalls: number;
  avgDrawCalls: number;
  maxTriangles: number;
  cutToRouteMs: number | null;
  cutToFirstFrameMs: number | null;
}

export interface PerfHost {
  setMode(mode: RenderMode): void;
  readonly targetHz: number;
  readonly presenting: boolean;
  note(text: string): void;
}

interface Segment {
  mode: RenderMode;
  from: number;
  to: number;
  cutAt: number;
  cutFrameT: number;
  routeAt: number;
}

type Phase = 'idle' | 'warmup' | 'replay' | 'cooldown';

export class PerfHarness {
  // frame log
  private t = new Float64Array(CAP);
  private frame = new Float32Array(CAP);
  private cpu = new Float32Array(CAP);
  private calls = new Uint16Array(CAP);
  private tris = new Uint32Array(CAP);
  private ev = new Uint8Array(CAP);
  private n = 0;
  private lastT = -1;
  private pendingEv = EV_NONE;

  running = false;
  private phase: Phase = 'idle';
  private queue: RenderMode[] = [];
  private current: RenderMode = 'optimized';
  private phaseStart = 0;
  private waitStart = -1;
  private seg: Segment = { mode: 'optimized', from: 0, to: 0, cutAt: -1, cutFrameT: -1, routeAt: -1 };
  private segments: Segment[] = [];
  private twinRev = -1;
  private reroutePending = false;
  lastSummary: ModeSummary[] = [];
  lastFiles: Array<{ name: string; blob: Blob }> = [];

  constructor(private host: PerfHost, private net: NetManager, private store: SceneStore) {}

  /** Start the scripted run: optimized, then naive. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.segments = [];
    this.queue = ['optimized', 'naive'];
    this.nextMode();
  }

  private nextMode(): void {
    const mode = this.queue.shift();
    if (!mode) {
      this.finish();
      return;
    }
    this.current = mode;
    this.host.setMode(mode);
    if (this.net.mode !== 'mock') this.net.switchTo('mock');
    this.phase = 'warmup';
    this.phaseStart = performance.now();
    this.host.note(`Perf test: ${mode} mode, warming up…`);
  }

  /** Called by the app whenever an edit is sent (user or script). */
  markCut(): void {
    this.pendingEv = EV_CUT;
    if (this.running && this.phase === 'replay' && this.seg.cutAt < 0) {
      this.seg.cutAt = performance.now();
      this.reroutePending = true;
    }
  }

  /** Once per frame, after rendering. */
  record(now: number, cpuMs: number, calls: number, tris: number): void {
    if (this.store.rev.twin !== this.twinRev) {
      this.twinRev = this.store.rev.twin;
      if (this.pendingEv === EV_NONE) this.pendingEv = EV_TWIN;
    }
    const seg = this.seg;
    if (this.running && seg.cutAt >= 0 && seg.cutFrameT < 0) seg.cutFrameT = now;
    if (this.running && this.reroutePending && this.store.reroute?.done) {
      this.reroutePending = false;
      seg.routeAt = now;
      this.pendingEv = EV_ROUTE;
    }
    if (this.lastT >= 0 && this.n < CAP) {
      const i = this.n++;
      this.t[i] = now;
      this.frame[i] = now - this.lastT;
      this.cpu[i] = cpuMs;
      this.calls[i] = Math.min(calls, 65535);
      this.tris[i] = tris;
      this.ev[i] = this.pendingEv;
    }
    this.pendingEv = EV_NONE;
    this.lastT = now;
    if (this.running) this.step(now);
  }

  private step(now: number): void {
    const mock = this.net.mock;
    switch (this.phase) {
      case 'warmup':
        if (now - this.phaseStart > 1500 && mock) {
          mock.restart();
          this.seg = { mode: this.current, from: this.n, to: this.n, cutAt: -1, cutFrameT: -1, routeAt: -1 };
          this.reroutePending = false;
          this.waitStart = -1;
          this.phase = 'replay';
          this.phaseStart = now;
          this.host.note(`Perf test: ${this.current} mode, replaying the GHZ-5 cut…`);
        }
        break;
      case 'replay':
        if (!mock) break;
        // Scripted cut: when the recording pauses for the cut, make it 1 s later.
        if (mock.waitingFor && this.seg.cutAt < 0) {
          if (this.waitStart < 0) this.waitStart = now;
          if (now - this.waitStart > 1000) this.net.edit(mock.waitingFor);
        }
        if (mock.done || now - this.phaseStart > 30000) {
          this.phase = 'cooldown';
          this.phaseStart = now;
        }
        break;
      case 'cooldown':
        if (now - this.phaseStart > 2000) {
          this.seg.to = this.n;
          this.segments.push(this.seg);
          this.phase = 'idle';
          this.nextMode();
        }
        break;
      default:
        break;
    }
  }

  private finish(): void {
    this.running = false;
    this.phase = 'idle';
    this.host.setMode('optimized');
    this.lastSummary = this.segments.map((s) => this.summarise(s));
    const lines = this.lastSummary.map(
      (s) =>
        `${s.mode}: avg ${s.avgFrameMs.toFixed(2)} ms, p95 ${s.p95FrameMs.toFixed(2)} ms, dropped ${s.droppedFrames} (${s.droppedDuringCut} during cut), calls max ${s.maxDrawCalls}, cut>route ${s.cutToRouteMs === null ? '—' : s.cutToRouteMs.toFixed(0) + ' ms'}`,
    );
    this.host.note(`Perf log from this device (${this.host.presenting ? 'in VR' : 'not in VR'}):\n${lines.join('\n')}`);
    void this.export(lines);
  }

  private summarise(seg: Segment): ModeSummary {
    const hz = this.host.targetHz;
    const budget = 1000 / hz;
    const ft: number[] = [];
    let cpu = 0, dropped = 0, droppedCut = 0, maxCalls = 0, sumCalls = 0, maxTris = 0;
    const cutEnd = (seg.routeAt >= 0 ? seg.routeAt : seg.cutAt) + 1000;
    for (let i = seg.from; i < seg.to; i++) {
      const f = this.frame[i];
      ft.push(f);
      cpu += this.cpu[i];
      if (f > budget * 1.5) {
        dropped++;
        if (seg.cutAt >= 0 && this.t[i] >= seg.cutAt && this.t[i] <= cutEnd) droppedCut++;
      }
      maxCalls = Math.max(maxCalls, this.calls[i]);
      sumCalls += this.calls[i];
      maxTris = Math.max(maxTris, this.tris[i]);
    }
    const n = Math.max(1, ft.length);
    const sorted = ft.slice().sort((a, b) => a - b);
    return {
      mode: seg.mode,
      frames: ft.length,
      seconds: ft.length ? (this.t[seg.to - 1] - this.t[seg.from]) / 1000 : 0,
      targetHz: hz,
      avgFrameMs: ft.reduce((a, b) => a + b, 0) / n,
      p95FrameMs: sorted[Math.floor(sorted.length * 0.95)] ?? 0,
      maxFrameMs: sorted[sorted.length - 1] ?? 0,
      avgCpuMs: cpu / n,
      droppedFrames: dropped,
      droppedDuringCut: droppedCut,
      maxDrawCalls: maxCalls,
      avgDrawCalls: sumCalls / n,
      maxTriangles: maxTris,
      cutToRouteMs: seg.cutAt >= 0 && seg.routeAt >= 0 ? seg.routeAt - seg.cutAt : null,
      cutToFirstFrameMs: seg.cutAt >= 0 && seg.cutFrameT >= 0 ? seg.cutFrameT - seg.cutAt : null,
    };
  }

  /** CSV of the frames in the recorded segments. */
  csv(): string {
    const rows = ['mode,frame,t_ms,frame_ms,cpu_ms,dropped,draw_calls,triangles,event'];
    const budget = 1000 / this.host.targetHz;
    for (const seg of this.segments) {
      const t0 = this.t[seg.from];
      for (let i = seg.from; i < seg.to; i++) {
        rows.push([seg.mode, i - seg.from, (this.t[i] - t0).toFixed(2), this.frame[i].toFixed(3), this.cpu[i].toFixed(3), this.frame[i] > budget * 1.5 ? 1 : 0, this.calls[i], this.tris[i], EV_NAMES[this.ev[i]]].join(','));
      }
    }
    return rows.join('\n') + '\n';
  }

  /** Frame-time chart: one line per mode, budget line, cut markers. */
  chart(): HTMLCanvasElement {
    const W = 1400, H = 560, L = 70, R = 20, T = 50, B = 60;
    const cv = document.createElement('canvas');
    cv.width = W;
    cv.height = H;
    const g = cv.getContext('2d')!;
    g.fillStyle = '#0d1117';
    g.fillRect(0, 0, W, H);
    const budget = 1000 / this.host.targetHz;
    let maxT = 1;
    let maxF = budget * 2;
    for (const s of this.segments) {
      if (s.to > s.from) maxT = Math.max(maxT, this.t[s.to - 1] - this.t[s.from]);
      for (let i = s.from; i < s.to; i++) maxF = Math.max(maxF, Math.min(this.frame[i], 100));
    }
    const x = (ms: number) => L + (ms / maxT) * (W - L - R);
    const y = (f: number) => H - B - (Math.min(f, maxF) / maxF) * (H - T - B);
    g.strokeStyle = '#2a3340';
    g.fillStyle = '#8ea0b4';
    g.font = '14px sans-serif';
    for (let f = 0; f <= maxF; f += 5) {
      g.beginPath();
      g.moveTo(L, y(f));
      g.lineTo(W - R, y(f));
      g.stroke();
      g.fillText(`${f} ms`, 8, y(f) + 4);
    }
    for (let ms = 0; ms <= maxT; ms += 2000) {
      g.fillStyle = '#8ea0b4';
      g.fillText(`${(ms / 1000).toFixed(0)} s`, x(ms) - 8, H - B + 18);
    }
    g.strokeStyle = '#ffcf5a';
    g.setLineDash([6, 6]);
    g.beginPath();
    g.moveTo(L, y(budget));
    g.lineTo(W - R, y(budget));
    g.stroke();
    g.setLineDash([]);
    g.fillStyle = '#ffcf5a';
    g.fillText(`budget ${budget.toFixed(1)} ms (${this.host.targetHz} Hz)`, W - 260, y(budget) - 6);
    const colors: Record<RenderMode, string> = { optimized: '#5ad2ff', naive: '#ff6b5e' };
    for (const s of this.segments) {
      const t0 = this.t[s.from];
      g.strokeStyle = colors[s.mode];
      g.lineWidth = 1.5;
      g.beginPath();
      for (let i = s.from; i < s.to; i++) {
        const px = x(this.t[i] - t0), py = y(this.frame[i]);
        if (i === s.from) g.moveTo(px, py);
        else g.lineTo(px, py);
      }
      g.stroke();
      if (s.cutAt >= 0) {
        g.setLineDash([2, 4]);
        g.beginPath();
        g.moveTo(x(s.cutAt - t0), T);
        g.lineTo(x(s.cutAt - t0), H - B);
        g.stroke();
        g.setLineDash([]);
      }
    }
    g.fillStyle = '#e8eef7';
    g.font = 'bold 18px sans-serif';
    g.fillText(`Frame time during the scripted GHZ-5 cut (dotted line = cut) · ${this.host.presenting ? 'in VR' : 'not in VR'}`, L, 30);
    g.font = '14px sans-serif';
    let lx = L;
    for (const s of this.segments) {
      g.fillStyle = colors[s.mode];
      g.fillText(`— ${s.mode}`, lx, H - 20);
      lx += 140;
    }
    g.fillStyle = '#8ea0b4';
    g.fillText('time since replay start', W / 2 - 70, H - 20);
    return cv;
  }

  private async export(lines: string[]): Promise<void> {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const csv = this.csv();
    const png = this.chart().toDataURL('image/png');
    const summary = JSON.stringify({ stamp, presenting: this.host.presenting, userAgent: navigator.userAgent, summary: this.lastSummary }, null, 2);
    const pngBlob = await (await fetch(png)).blob();
    this.lastFiles = [
      { name: `perf-${stamp}.csv`, blob: new Blob([csv], { type: 'text/csv' }) },
      { name: `perf-${stamp}.png`, blob: pngBlob },
      { name: `perf-${stamp}.json`, blob: new Blob([summary], { type: 'application/json' }) },
    ];
    let where: string;
    try {
      const r = await fetch(`${import.meta.env.BASE_URL}__perf/save`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ stamp, csv, png, summary }),
      });
      if (!r.ok) throw new Error(String(r.status));
      where = `saved on the laptop: perf-logs/perf-${stamp}.*`;
    } catch {
      where = 'dev server not reachable; use "Download perf logs" on the desktop page';
    }
    this.host.note(`Perf log from this device:\n${lines.join('\n')}\n(${where})`);
  }

  /** Desktop: download the last perf files. */
  download(): void {
    for (const f of this.lastFiles) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(f.blob);
      a.download = f.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
  }
}
