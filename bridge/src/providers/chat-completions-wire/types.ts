export type ChatCompletionToolCall = {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
} & Record<string, unknown>;

export type ChatCompletionsAdapterOptions = {
  /** OpenRouter uses reasoning.effort; Gemini's compatible endpoint uses reasoning_effort. */
  reasoningRequest?: 'nested' | 'flat';
  /** OpenRouter requires opaque reasoning_details to survive a tool round. */
  preserveReasoningDetails?: boolean;
};
