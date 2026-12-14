// Live frame statistics for the performance overlay (perf/overlay.ts). Measured on the
// device that runs the app, from the frame timestamps the browser (or XR runtime) gives
// each animation frame. No allocations per frame.

/** Frames kept for the frame-time graph. */
export const HISTORY = 60;
/** How often the numbers on the overlay change (ms): readable, and text is rebuilt rarely. */
export const WINDOW_MS = 500;

export class PerfMeter {
  /** Frames per second over the last full window; 0 until one window has passed. */
  fps = 0;
  /** Longest frame in the last full window (ms). */
  worstMs = 0;
  /** Average CPU time of a frame (update + render submit) in the last full window (ms). */
  cpuMs = 0;
  /** Draw calls and triangles of the last frame (both eyes when in VR). */
  calls = 0;
  tris = 0;
  /** Frame times (ms), ring buffer; `head` is the next slot to write. */
  readonly history = new Float32Array(HISTORY);
  head = 0;
  filled = 0;
  /** Increments when the windowed numbers change. */
  revision = 0;

  private last = -1;
  private winStart = -1;
  private winFrames = 0;
  private winWorst = 0;
  private winCpu = 0;

  /** Forget the history (after a pause, e.g. entering or leaving VR). */
  reset(): void {
    this.last = -1;
    this.winStart = -1;
    this.winFrames = 0;
    this.winWorst = 0;
    this.winCpu = 0;
    this.history.fill(0);
    this.head = 0;
    this.filled = 0;
  }

  /** t: frame timestamp (ms). cpuMs: time spent in our frame function. */
  frame(t: number, cpuMs: number, calls: number, tris: number): void {
    this.calls = calls;
    this.tris = tris;
    if (this.last >= 0) {
      const dt = t - this.last;
      if (dt > 0 && dt < 1000) {
        this.history[this.head] = dt;
        this.head = (this.head + 1) % HISTORY;
        this.filled = Math.min(HISTORY, this.filled + 1);
        if (dt > this.winWorst) this.winWorst = dt;
      } else if (dt >= 1000) {
        // A pause (tab hidden, session start): start a new window rather than report it.
        this.winStart = -1;
      }
    }
    this.last = t;
    if (this.winStart < 0) {
      this.winStart = t;
      this.winFrames = 0;
      this.winWorst = 0;
      this.winCpu = 0;
      return;
    }
    this.winFrames++;
    this.winCpu += cpuMs;
    const span = t - this.winStart;
    if (span >= WINDOW_MS) {
      this.fps = (this.winFrames * 1000) / span;
      this.worstMs = this.winWorst;
      this.cpuMs = this.winCpu / this.winFrames;
      this.revision++;
      this.winStart = t;
      this.winFrames = 0;
      this.winWorst = 0;
      this.winCpu = 0;
    }
  }
}
