import type { ApplyOpts } from './types.ts';

/** Thrown when the user aborts a batch part-way. */
export class AbortedApply extends Error {
  readonly done: number;
  readonly total: number;
  constructor(done: number, total: number) {
    super(`stopped after ${done} of ${total}`);
    this.done = done;
    this.total = total;
  }
}

/** Applies one item at a time, reporting progress and stopping before the next one on Abort. */
export async function applyInSteps<Item>(
  items: readonly Item[],
  { signal, progress }: ApplyOpts,
  applyItem: (item: Item, doneCount: number) => Promise<void>,
): Promise<void> {
  for (const [doneCount, item] of items.entries()) {
    if (signal?.aborted) throw new AbortedApply(doneCount, items.length);

    await applyItem(item, doneCount);
    progress?.(doneCount + 1, items.length);
  }
}
