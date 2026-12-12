/**
 * Leave this many tokens free for a local model's answer. Both the Bridge and
 * the dormant plugin engine use it so their prompt-window accounting does not
 * drift before the plugin becomes an active provider.
 */
export const LOCAL_MODEL_REPLY_RESERVE_TOKENS = 4096;

/** Rough and deliberately conservative: Ukrainian takes more tokens per character than English. */
export const LOCAL_MODEL_CONTEXT_CHARS_PER_TOKEN = 3;

/**
 * A character estimate for the prompt portion of a local model context. A
 * caller that requires a usable prompt must reject zero or negative results.
 */
export function localModelPromptCharacterBudget(contextTokens: number): number {
  return (contextTokens - LOCAL_MODEL_REPLY_RESERVE_TOKENS) * LOCAL_MODEL_CONTEXT_CHARS_PER_TOKEN;
}
