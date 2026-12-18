import type { QueuedTurn } from '../../contracts/plugin-contracts.ts';

/**
 * The queue with `item` at its 1-based `position` (clamped), or at the end without one. A
 * request the queue already holds moves rather than appearing twice.
 */
export function placeQueued(queue: readonly QueuedTurn[], item: QueuedTurn, position?: number): QueuedTurn[] {
  const others = queue.filter((queued) => queued.id !== item.id);
  const at = position === undefined ? others.length : Math.max(0, Math.min(position - 1, others.length));
  return [...others.slice(0, at), item, ...others.slice(at)];
}

/** The queue without the request `id`; the same array when it wasn't there. */
export function withoutQueued(queue: readonly QueuedTurn[], id: string): readonly QueuedTurn[] {
  return queue.some((queued) => queued.id === id) ? queue.filter((queued) => queued.id !== id) : queue;
}
