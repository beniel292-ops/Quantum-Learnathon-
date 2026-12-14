import { describe, expect, it } from 'vitest';
import { HISTORY, PerfMeter, WINDOW_MS } from '../src/perf/meter';

function run(m: PerfMeter, frames: number, dtMs: number, start = 0): number {
  let t = start;
  for (let i = 0; i < frames; i++) {
    m.frame(t, 2, 40, 1000);
    t += dtMs;
  }
  return t;
}

describe('PerfMeter', () => {
  it('reports nothing before one window has passed', () => {
    const m = new PerfMeter();
    run(m, 10, 1000 / 72);
    expect(m.fps).toBe(0);
    expect(m.revision).toBe(0);
  });

  it('measures the frame rate from timestamps', () => {
    const m = new PerfMeter();
    run(m, 200, 1000 / 72);
    expect(m.fps).toBeCloseTo(72, 0);
    expect(m.cpuMs).toBeCloseTo(2, 5);
    expect(m.calls).toBe(40);
  });

  it('records the worst frame in the window', () => {
    const m = new PerfMeter();
    const t = run(m, 10, 10);
    m.frame(t + 35, 2, 40, 0); // a 45 ms frame
    run(m, Math.ceil(WINDOW_MS / 10) + 2, 10, t + 45);
    expect(m.revision).toBeGreaterThan(0);
    expect(m.worstMs).toBe(45);
  });

  it('keeps a bounded history of frame times', () => {
    const m = new PerfMeter();
    run(m, HISTORY * 3, 11);
    expect(m.filled).toBe(HISTORY);
    expect(Array.from(m.history).every((v) => Math.abs(v - 11) < 1e-3)).toBe(true);
  });

  it('does not report a pause as a slow frame', () => {
    const m = new PerfMeter();
    const t = run(m, 100, 10);
    run(m, 100, 10, t + 5000);
    expect(Math.max(...Array.from(m.history))).toBeLessThan(11);
    expect(m.fps).toBeCloseTo(100, 0);
  });
});
