export const PLUGIN_ENGINE_CHAT_TEXT = {
  provider: 'Browser-local Hugging Face',
  preparing: 'Preparing browser-local model',
  generating: 'Generating with browser-local model',
} as const;

/**
 * A distinct provider id prevents a browser-local model from colliding with
 * Bridge's real `ollama` provider in the unified picker.
 */
export const PLUGIN_ENGINE_CHAT_PROVIDER = 'native-huggingface';

/** Images reach the model with the question; more would not fit its prompt. */
export const MAX_QUESTION_IMAGES = 2;

/** Shown when a browser-local reply stops at its token limit instead of finishing. */
export const LENGTH_NOTICE =
  'The reply reached the browser-local length limit and was cut off. Ask it to continue, or ask a narrower question.';

export const TURN_FAILURE = {
  stopped: 'The local Plugin engine request was stopped.',
  outOfMemory: 'WebGPU ran out of memory. The local worker was reset; retry the request now.',
  tooLarge: 'This request is too large for the browser GPU. Start a new chat or ask a narrower question.',
  other: 'The local Plugin engine request could not finish. Check the local model and try again.',
} as const;
