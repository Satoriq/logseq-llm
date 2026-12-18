import type { NativeRagContext } from './index.ts';

/** No note matched the question, so the model gets no note text. */
export const NO_NOTES_FOUND: NativeRagContext = { text: '', sources: [], passages: [] };

/**
 * The lowest vector score (normalized dot product, Qwen3-Embedding-0.6B) at
 * which a note counts as related. Measured 2026-12-18: unrelated notes score up
 * to about 0.43, loosely related ones 0.46-0.50, the right note 0.54 or more.
 * Notes added to a question automatically need a clear match; a model's own
 * `search_knowledge` call gets looser matches too, because it chose to look.
 */
export const RAG_MIN_SCORE = { automatic: 0.45, requested: 0.35 } as const;

/** Why notes are searched: added to a question automatically, or requested by a model. */
export type RagSearchPurpose = keyof typeof RAG_MIN_SCORE;
