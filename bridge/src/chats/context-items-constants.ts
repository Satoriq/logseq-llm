import type { ContextItem } from './chat-store/index.ts';

/** What an attached note shares when the turn didn't say: its metadata and its text. */
export const FULL_CONTEXT_VIEW: Omit<ContextItem, 'uuid'> = { metadata: true, text: true };
