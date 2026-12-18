import type { MemoryView } from './memory-page.ts';

/** The views that hold no memory. `unavailable`: the graph couldn't be read; `missing`: there is no such page yet. */
export const EMPTY_MEMORY_VIEW = {
  unavailable: { state: 'unavailable', text: '', sentUuids: [], hiddenCount: 0 },
  missing: { state: 'missing', text: '', sentUuids: [], hiddenCount: 0 },
} satisfies Record<string, MemoryView>;

/** The "Memory sent with each message" choices. 0 means none is sent; the model can still read the page itself. */
export const MEMORY_WORD_CHOICES: readonly number[] = [0, 250, 500, 1_000, 2_000];
