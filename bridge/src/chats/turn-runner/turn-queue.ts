import { randomUUID } from 'node:crypto';
import type { Effort } from '../../providers/provider-types.ts';
import type { QueuedTurn } from '../chat-store/index.ts';
import type { QueuedDone, StartTurnInput } from './types.ts';

/** Request fields that are stored, and restored, only when they were given. */
function optionalFields(
  source: StartTurnInput | QueuedTurn,
): Pick<QueuedTurn, 'retrieved' | 'attachments' | 'model' | 'contextItems' | 'web' | 'options' | 'mode' | 'display'> {
  const { attachments, contextItems, options } = source;
  return {
    ...(attachments && attachments.length > 0
      ? { attachments: attachments.map((attachment) => ({ ...attachment })) }
      : {}),
    ...(source.model ? { model: source.model } : {}),
    ...(source.retrieved ? { retrieved: source.retrieved.map((ref) => ({ ...ref })) } : {}),
    ...(contextItems ? { contextItems: contextItems.map((item) => ({ ...item })) } : {}),
    ...(source.web === true ? { web: true } : {}),
    ...(options ? { options: { ...options } } : {}),
    ...(source.mode ? { mode: source.mode } : {}),
    ...(source.display ? { display: source.display } : {}),
  };
}

export function queuedTurnFrom(input: StartTurnInput): QueuedTurn {
  return {
    id: randomUUID(),
    queuedAt: Date.now(),
    text: input.text,
    providerId: input.providerId,
    effort: input.effort,
    contextUuids: [...input.contextUuids],
    ...optionalFields(input),
  };
}

export function turnInputFrom(queuedTurn: QueuedTurn): StartTurnInput {
  return {
    text: queuedTurn.text,
    providerId: queuedTurn.providerId,
    effort: queuedTurn.effort as Effort,
    contextUuids: queuedTurn.contextUuids,
    ...optionalFields(queuedTurn),
  };
}

/** Serializes enqueue/dequeue storage changes per chat, so no request can jump or overwrite one. */
export class ChatLocks {
  readonly #locks = new Map<string, Promise<void>>();

  async run<Result>(chatId: string, work: () => Promise<Result>): Promise<Result> {
    const previousLock = this.#locks.get(chatId) ?? Promise.resolve();
    const { promise: marker, resolve: release } = Promise.withResolvers<void>();
    this.#locks.set(chatId, marker);
    await previousLock;

    try {
      return await work();
    } finally {
      release();
      if (this.#locks.get(chatId) === marker) this.#locks.delete(chatId);
    }
  }
}

/** Lets the @ai worker await a request that was initially queued. */
export class QueuedCompletions {
  readonly #byTurn = new Map<string, QueuedDone>();

  waitFor(turnId: string): Promise<void> {
    const existing = this.#byTurn.get(turnId);
    if (existing) return existing.done;

    const { promise: done, resolve } = Promise.withResolvers<void>();
    this.#byTurn.set(turnId, { done, resolve });
    return done;
  }

  finish(turnId: string): void {
    const completion = this.#byTurn.get(turnId);
    this.#byTurn.delete(turnId);
    completion?.resolve();
  }
}
