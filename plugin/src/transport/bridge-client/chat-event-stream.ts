import { parseBridgeEvent, readBridgeEventEnvelope } from '../../../../core/src/contracts/bridge-event-parser.ts';
import { BRIDGE_EVENT, bridgeEvent } from '../../../../core/src/contracts/bridge-events.ts';
import { parseJson } from '../../shared/json-utils.ts';
import { EVENT_STREAM } from './bridge-client-constants.ts';
import type { BridgeTransport } from './bridge-transport.ts';
import type { ChatSubscriber } from './types.ts';

const FRAME_BOUNDARY = '\n\n';

type EventBatch = { events: unknown[]; gap: boolean; epoch: string };

function frameData(frame: string): unknown[] {
  return frame
    .split('\n')
    .filter((line) => line.startsWith(EVENT_STREAM.dataPrefix))
    .map((line) => parseJson(line.slice(EVENT_STREAM.dataPrefix.length)));
}

/**
 * Follows one chat's events. Reconnects with backoff and resumes from the last
 * seq it saw, so nothing is lost.
 */
export class ChatEventStream {
  readonly #transport: BridgeTransport;
  readonly #chatId: string;
  readonly #subscriber: ChatSubscriber;
  readonly #abortController = new AbortController();
  #lastSequence: number;
  #retryDelayMs: number = EVENT_STREAM.firstRetryDelayMs;

  constructor(
    transport: BridgeTransport,
    { chatId, after, subscriber }: { chatId: string; after: number; subscriber: ChatSubscriber },
  ) {
    this.#transport = transport;
    this.#chatId = chatId;
    this.#lastSequence = after;
    this.#subscriber = subscriber;
  }

  stop(): void {
    this.#abortController.abort();
  }

  async run(): Promise<void> {
    this.#subscriber.onState({ state: 'connecting', mode: this.#transport.mode });

    while (!this.#isStopped()) {
      try {
        if (this.#transport.mode === 'direct') await this.#followDirect();
        else await this.#followByProxy();
      } catch (error) {
        if (this.#isStopped()) return;
        if (this.#transport.mode === 'direct' && this.#transport.fallBackToProxy(error)) continue;

        await this.#waitToRetry(error);
      }
    }
  }

  #isStopped(): boolean {
    return this.#abortController.signal.aborted;
  }

  async #waitToRetry(error: unknown): Promise<void> {
    this.#subscriber.onState({
      state: 'retrying',
      mode: this.#transport.mode,
      error: (error as Error).message,
    });
    await new Promise((resolve) => setTimeout(resolve, this.#retryDelayMs));
    this.#retryDelayMs = Math.min(this.#retryDelayMs * 2, EVENT_STREAM.maxRetryDelayMs);
  }

  #path(waitSeconds = 0): string {
    const wait = waitSeconds > 0 ? `&wait=${waitSeconds}` : '';
    // caps=approvals tells the bridge this panel can show approval cards (otherwise writes fail fast).
    return `/v1/chats/${encodeURIComponent(this.#chatId)}/events?after=${this.#lastSequence}&caps=approvals${wait}`;
  }

  async #followDirect(): Promise<void> {
    const stream = await this.#transport.openStream(this.#path(), this.#abortController.signal);
    this.#subscriber.onState({ state: 'live', mode: 'direct' });
    this.#retryDelayMs = EVENT_STREAM.firstRetryDelayMs;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let bufferedText = '';

    for (;;) {
      const { value, done } = await reader.read();
      if (done) throw new Error('event stream closed');

      bufferedText += decoder.decode(value, { stream: true });
      const frames = bufferedText.split(FRAME_BOUNDARY);
      bufferedText = frames.pop() ?? '';
      for (const raw of frames.flatMap(frameData)) this.#deliver(raw);
    }
  }

  async #followByProxy(): Promise<void> {
    this.#subscriber.onState({ state: 'live', mode: 'proxy' });
    let epoch: string | null = null;

    while (!this.#isStopped()) {
      const batch: EventBatch = await this.#transport.request<EventBatch>({
        method: 'GET',
        path: this.#path(EVENT_STREAM.longPollSeconds),
        timeoutMs: EVENT_STREAM.longPollTimeoutMs,
      });
      this.#retryDelayMs = EVENT_STREAM.firstRetryDelayMs;

      // A restarted bridge counts from 1 again; otherwise everything until the old seq would be skipped.
      if (epoch !== null && batch.epoch !== epoch) {
        this.#lastSequence = 0;
        this.#reportGap(batch.epoch);
      }

      epoch = batch.epoch;
      if (batch.gap) this.#reportGap(batch.epoch);

      for (const event of batch.events) this.#deliver(event);
    }
  }

  /** An event of a type this panel doesn't know still moves the cursor, but nothing reads it. */
  #deliver(raw: unknown): void {
    const envelope = readBridgeEventEnvelope(raw);
    if (envelope) this.#lastSequence = Math.max(this.#lastSequence, envelope.seq);

    const event = parseBridgeEvent(raw);
    if (event) this.#subscriber.onEvent(event);
  }

  #reportGap(epoch: string): void {
    this.#subscriber.onEvent(bridgeEvent({ seq: 0, epoch, ts: Date.now() }, { type: BRIDGE_EVENT.logGap, data: {} }));
  }
}
