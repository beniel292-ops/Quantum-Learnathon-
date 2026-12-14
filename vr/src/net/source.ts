// Common shape of the two event sources. Both feed the same sink: store.apply.
import type { InEvent, OutType } from '../protocol/types';

export type Sink = (ev: InEvent) => void;

export interface Source {
  readonly kind: 'mock' | 'live';
  start(): void;
  stop(): void;
  /** Called once per frame with performance.now(). Never allocates when idle. */
  update(now: number): void;
  /** Sends a command; returns its envelope seq, or -1 if it could not be sent. */
  send(type: OutType, payload: Record<string, unknown>): number;
}
