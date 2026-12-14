// Mock mode: replays a recorded JSONL run, spacing events by their ts differences.
// Events are re-numbered so replays can restart without looking like duplicates.
//
// The recording pauses at a recorded twin edit (for example "cut link 0-1") until
// the user makes the same edit, so the demo flows from the user's action. Other
// edits are acknowledged locally (there is no backend to re-route them).
import { parseEnvelope, parseEdit, sameEdit, toEvent } from '../protocol/parse';
import type { OutType, TwinEdit } from '../protocol/types';
import type { SceneStore } from '../store/store';
import type { Sink, Source } from './source';

interface Line {
  raw: Record<string, unknown>;
  type: string;
  ts: number;
  edit?: TwinEdit;
}

export interface MockOptions {
  fixtureUrl: string;
  speed?: number;
  /** Do not pause at recorded edits. */
  autoEdit?: boolean;
}

export class MockSource implements Source {
  readonly kind = 'mock' as const;
  private lines: Line[] = [];
  private idx = 0;
  private t0 = -1;
  private tsBase = 0;
  private emitSeq = 0;
  private outSeq = 0;
  private running = false;
  /** Index of a recorded edit line the user has already made: play it, do not pause. */
  private confirmedIdx = -1;
  private loading?: Promise<void>;
  /** Set while the replay waits for the user to make this edit. */
  waitingFor?: TwinEdit;
  template?: string;
  fake = false;

  constructor(private sink: Sink, private store: SceneStore, private opts: MockOptions) {}

  private load(): Promise<void> {
    if (!this.loading) {
      this.loading = fetch(this.opts.fixtureUrl)
        .then((r) => {
          if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
          return r.text();
        })
        .then((text) => {
          this.lines = [];
          for (const l of text.split('\n')) {
            if (!l.trim()) continue;
            try {
              const raw = JSON.parse(l) as Record<string, unknown>;
              const p = (raw.payload ?? {}) as Record<string, unknown>;
              this.lines.push({ raw, type: String(raw.type), ts: Number(raw.ts) || 0, edit: raw.type === 'twin.updated' ? parseEdit(p.edit) : undefined });
              if (raw.type === 'run.started' && !this.template) this.template = String(p.template ?? '');
              if (JSON.stringify(raw).includes('FAKE')) this.fake = true;
            } catch {
              /* skip bad line */
            }
          }
          this.tsBase = this.lines.length ? this.lines[0].ts : 0;
        })
        .catch((e: unknown) => {
          this.store.setMessage(`Mock: cannot load ${this.opts.fixtureUrl} (${String(e)})`, 'error');
        });
    }
    return this.loading;
  }

  start(): void {
    this.store.setConn('mock');
    void this.load().then(() => this.restart());
  }

  /** Replay the recording from the beginning. */
  restart(): void {
    this.store.reset();
    this.store.setConn('mock');
    this.idx = 0;
    this.confirmedIdx = -1;
    this.waitingFor = undefined;
    this.t0 = performance.now();
    this.running = true;
  }

  stop(): void {
    this.running = false;
  }

  get done(): boolean {
    return this.running && this.idx >= this.lines.length;
  }

  update(now: number): void {
    if (!this.running || this.waitingFor) return;
    const speed = this.opts.speed ?? 1;
    while (this.idx < this.lines.length) {
      const line = this.lines[this.idx];
      const due = this.t0 + (line.ts - this.tsBase) / speed;
      if (now < due) return;
      if (line.edit && !this.opts.autoEdit && this.idx !== this.confirmedIdx) {
        this.waitingFor = line.edit;
        const t = line.edit.target;
        const name = 'qubit' in t ? `qubit ${t.qubit}` : `link ${t.a}-${t.b}`;
        this.store.setMessage(`Mock replay paused: ${line.edit.op === 'cut_link' ? 'cut' : 'edit'} ${name} to continue the recording.`, 'info');
        return;
      }
      this.emit(line.raw);
      this.idx++;
    }
  }

  private emit(raw: Record<string, unknown>): void {
    const env = parseEnvelope({ ...raw, seq: ++this.emitSeq });
    if (env) this.sink(toEvent(env));
  }

  send(type: OutType, payload: Record<string, unknown>): number {
    const seq = ++this.outSeq;
    const now = performance.now();
    if (type === 'cmd.run') {
      const tpl = typeof payload.template === 'string' ? payload.template : '';
      if (this.template && tpl === this.template) {
        void this.load().then(() => this.restart());
      } else {
        this.store.setMessage(`Mock mode has no recording for "${tpl || 'that circuit'}". Switch to Live to run it.`, 'info');
      }
      return seq;
    }
    if (type === 'cmd.twin_edit') {
      const edit = parseEdit(payload);
      if (!edit) return seq;
      if (this.waitingFor && sameEdit(this.waitingFor, edit)) {
        // Continue the recording from the paused edit, right now.
        this.waitingFor = undefined;
        this.confirmedIdx = this.idx;
        this.store.setMessage('Edit sent. Re-routing…', 'info');
        this.t0 = now - (this.lines[this.idx].ts - this.tsBase) / (this.opts.speed ?? 1);
        this.update(now);
        return seq;
      }
      // The user made the recorded edit before the replay reached it: jump ahead to it.
      for (let i = this.idx; i < this.lines.length; i++) {
        const e = this.lines[i].edit;
        if (!e) continue;
        if (sameEdit(e, edit)) {
          this.confirmedIdx = i;
          this.t0 = now - (this.lines[i].ts - this.tsBase) / (this.opts.speed ?? 1);
          this.update(now);
          return seq;
        }
        break;
      }
      // No recorded re-route for this edit: acknowledge it as the backend would.
      const version = (this.store.twin?.version ?? 0) + 1;
      this.emit({ v: 1, type: 'twin.updated', ts: this.lines[Math.max(0, this.idx - 1)]?.ts ?? 0, payload: { version, edit: { op: edit.op, target: edit.target, value: edit.value } } });
      if (edit.op === 'cut_link' || edit.op === 'restore') {
        this.store.setMessage('Mock: edit applied. The recording has no re-route for it; use Live for a real re-route.', 'info');
      }
      return seq;
    }
    return seq;
  }
}
