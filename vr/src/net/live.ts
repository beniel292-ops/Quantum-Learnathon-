// Live mode: one WebSocket to the laptop backend (ws://localhost:8000/ws through
// adb reverse). Reconnects with backoff, sends cmd.resume with the last applied
// seq, and exchanges ping/pong every 2 s.
import { parseMessage } from '../protocol/parse';
import { PROTOCOL_VERSION, type OutType } from '../protocol/types';
import type { SceneStore } from '../store/store';
import type { Sink, Source } from './source';

const PING_MS = 2000;
const DEAD_MS = 6000;

export class LiveSource implements Source {
  readonly kind = 'live' as const;
  private ws?: WebSocket;
  private outSeq = 0;
  private lastRx = 0;
  private lastPing = 0;
  private backoff = 500;
  private resumeSent = false;
  private stopped = true;
  private everOpened = false;
  private retryTimer = 0;

  constructor(private url: string, private sink: Sink, private store: SceneStore) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.ws?.close();
    this.ws = undefined;
    this.store.setConn('offline');
  }

  private connect(): void {
    if (this.stopped) return;
    this.store.setConn(this.everOpened ? 'reconnecting' : 'connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this.scheduleRetry();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.everOpened = true;
      this.backoff = 500;
      this.lastRx = performance.now();
      this.resumeSent = false;
      this.store.setConn('live');
      if (this.store.lastSeq > 0) this.sendResume();
    };
    ws.onmessage = (m) => {
      this.lastRx = performance.now();
      const ev = parseMessage(typeof m.data === 'string' ? m.data : '');
      if (!ev) return;
      if (ev.type === 'ping') {
        this.send('pong', {});
        return;
      }
      if (ev.type === 'pong') return;
      this.sink(ev);
      if (ev.type === 'hello' && ev.protocol !== undefined && ev.protocol !== PROTOCOL_VERSION) {
        this.store.setMessage(`Backend speaks protocol ${ev.protocol}, app speaks ${PROTOCOL_VERSION}.`, 'error');
      }
      if (this.store.needResume && !this.resumeSent) this.sendResume();
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = undefined;
      if (!this.stopped) this.scheduleRetry();
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  private scheduleRetry(): void {
    this.store.setConn('reconnecting');
    clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => this.connect(), this.backoff);
    this.backoff = Math.min(this.backoff * 2, 4000);
  }

  private sendResume(): void {
    if (this.send('cmd.resume', { last_seq: this.store.lastSeq }) >= 0) {
      this.resumeSent = true;
      this.store.needResume = false;
    }
  }

  update(now: number): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (now - this.lastPing >= PING_MS) {
      this.lastPing = now;
      this.send('ping', {});
    }
    if (now - this.lastRx > DEAD_MS) ws.close(); // no traffic, not even pong: treat as dropped
    if (this.store.needResume && !this.resumeSent) this.sendResume();
  }

  send(type: OutType, payload: Record<string, unknown>): number {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return -1;
    const seq = ++this.outSeq;
    ws.send(JSON.stringify({ v: PROTOCOL_VERSION, seq, type, ts: Date.now(), payload }));
    if (type === 'cmd.resume') this.resumeSent = true;
    return seq;
  }
}
