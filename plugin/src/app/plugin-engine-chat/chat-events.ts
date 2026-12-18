import {
  bridgeEvent,
  type BridgeEventBody,
  type BridgeEventEnvelope,
} from '../../../../core/src/contracts/bridge-events.ts';
import type { ChatSubscriber } from '../../transport/bridge-client/index.ts';

const EPOCH = 'plugin-engine-v1';

/** Numbers and delivers the events of browser-local chats, as the Bridge's event log does for its own. */
export class EngineChatEvents {
  readonly epoch = EPOCH;
  readonly #now: () => number;
  readonly #subscribers = new Map<string, Set<ChatSubscriber>>();
  readonly #sequences = new Map<string, number>();

  constructor(now: () => number) {
    this.#now = now;
  }

  lastSequence(chatId: string): number {
    return this.#sequences.get(chatId) ?? 0;
  }

  subscribe(chatId: string, subscriber: ChatSubscriber): () => void {
    const subscribers = this.#subscribers.get(chatId) ?? new Set<ChatSubscriber>();
    this.#subscribers.set(chatId, subscribers.add(subscriber));
    subscriber.onState({ state: 'live', mode: 'direct' });

    return () => {
      subscribers.delete(subscriber);
      if (subscribers.size === 0 && this.#subscribers.get(chatId) === subscribers) this.#subscribers.delete(chatId);
    };
  }

  emit(chatId: string, turnId: string | undefined, body: BridgeEventBody): void {
    const event = bridgeEvent(this.#nextEnvelope(chatId, turnId), body);
    for (const subscriber of this.#subscribers.get(chatId) ?? []) subscriber.onEvent(event);
  }

  forget(chatId: string): void {
    this.#sequences.delete(chatId);
  }

  /** The next place in this chat's local log. */
  #nextEnvelope(chatId: string, turnId: string | undefined): BridgeEventEnvelope {
    const seq = this.lastSequence(chatId) + 1;
    this.#sequences.set(chatId, seq);
    return { seq, epoch: EPOCH, ts: this.#now(), ...(turnId === undefined ? {} : { turnId }) };
  }
}
