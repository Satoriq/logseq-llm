import { log } from '../../observability/bridge-logger/index.ts';
import {
  bridgeEvent,
  eventBody,
  type BridgeEvent,
  type BridgeEventPayloads,
  type BridgeEventType,
} from '../../../../core/src/contracts/bridge-events.ts';
import type { SinceResult } from './types.ts';

export type { BridgeEvent, SinceResult } from './types.ts';

/**
 * Per-chat event log with sequence numbers. The SSE stream and the long-poll
 * fallback both read from it, so a client that reconnects with `after=<seq>`
 * misses nothing (as long as the events are still retained).
 */

const DEFAULT_MAX_EVENTS = 5_000;

export class EventLog {
  readonly epoch: string;
  readonly maxEvents: number;
  #events: BridgeEvent[] = [];
  #seq = 0;
  #listeners = new Set<(event: BridgeEvent) => void>();

  constructor(epoch: string, maxEvents = DEFAULT_MAX_EVENTS) {
    this.epoch = epoch;
    this.maxEvents = maxEvents;
  }

  get lastSeq(): number {
    return this.#seq;
  }

  append<Type extends BridgeEventType>(type: Type, data: BridgeEventPayloads[Type], turnId?: string): BridgeEvent {
    this.#seq += 1;
    const place = { seq: this.#seq, epoch: this.epoch, ts: Date.now(), ...(turnId === undefined ? {} : { turnId }) };
    const event = bridgeEvent(place, eventBody(type, data));
    if (
      event.type === 'notice' &&
      event.data.code !== 'chat.notification' &&
      event.data.code &&
      !['context.graph_read', 'context.processing'].includes(event.data.code)
    ) {
      log.warn('Chat warning', { code: event.data.code });
    }
    this.#events.push(event);

    if (this.#events.length > this.maxEvents) {
      this.#events.splice(0, this.#events.length - this.maxEvents);
    }

    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch {
        // A broken subscriber must not break the log.
      }
    }

    return event;
  }

  since(after: number): SinceResult {
    const first = this.#events[0];
    const gap = first !== undefined && after < first.seq - 1;
    return { events: this.#events.filter((event) => event.seq > after), gap };
  }

  subscribe(listener: (event: BridgeEvent) => void): () => void {
    this.#listeners.add(listener);

    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Resolves when an event with seq > after exists, the timeout passes, or the signal aborts. */
  waitForNew(after: number, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    if (this.#seq > after) return Promise.resolve();

    return new Promise((resolve) => {
      let settled = false;

      const finish = (): void => {
        if (settled) return;

        settled = true;
        clearTimeout(timer);
        unsubscribe();
        signal?.removeEventListener('abort', finish);
        resolve();
      };

      const timer = setTimeout(finish, timeoutMs);
      const unsubscribe = this.subscribe((event) => {
        if (event.seq > after) finish();
      });
      signal?.addEventListener('abort', finish, { once: true });
    });
  }
}

/** One SSE frame. JSON.stringify never emits raw newlines, so a single data line is safe. */
export function sseFrame(event: BridgeEvent): string {
  return `id: ${event.seq}\ndata: ${JSON.stringify(event)}\n\n`;
}
