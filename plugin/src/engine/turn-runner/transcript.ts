import type { PluginOllamaMessage } from '../ollama/types.ts';
import {
  LOCAL_MODEL_CONTEXT_CHARS_PER_TOKEN,
  LOCAL_MODEL_REPLY_RESERVE_TOKENS,
  localModelPromptCharacterBudget,
} from '../../../../core/src/shared/local-model-context.ts';

const MAX_CONTEXT_TOKENS = 262_144;

/** Keep the same conservative local-reply reserve as the established Bridge provider. */
export const PLUGIN_ENGINE_REPLY_RESERVE_TOKENS = LOCAL_MODEL_REPLY_RESERVE_TOKENS;
/** A deliberately cautious estimate: Ukrainian and other non-English text use more tokens per character. */
export const PLUGIN_ENGINE_CONTEXT_CHARS_PER_TOKEN = LOCAL_MODEL_CONTEXT_CHARS_PER_TOKEN;

export type PluginEngineTranscriptMessage = Pick<PluginOllamaMessage, 'role' | 'content'>;

function messageCharacters(message: PluginEngineTranscriptMessage): number {
  return message.content.length;
}

/**
 * The portion of an Ollama context that may be occupied by the prompt. The
 * reply reserve prevents the host from silently discarding the start of a
 * long local transcript while it tries to leave room for the answer.
 */
export function pluginEnginePromptCharacterBudget(contextTokens: number): number {
  if (!Number.isSafeInteger(contextTokens) || contextTokens < 1 || contextTokens > MAX_CONTEXT_TOKENS) {
    throw new Error('plugin-engine turn context must be an integer from 1 to 262144');
  }

  const promptTokens = contextTokens - PLUGIN_ENGINE_REPLY_RESERVE_TOKENS;

  if (promptTokens < 1) {
    throw new Error(
      `plugin-engine turn context must exceed the ${PLUGIN_ENGINE_REPLY_RESERVE_TOKENS}-token reply reserve`,
    );
  }

  return localModelPromptCharacterBudget(contextTokens);
}

/**
 * Makes a bounded, text-only local-model prompt without changing the durable
 * journal. It keeps the injected system prompt and the current user message,
 * then retains the longest coherent suffix that starts with a user message.
 * This avoids passing an orphaned assistant reply after old history is removed.
 */
export function boundedPluginEngineTranscript(
  systemPrompt: string,
  transcript: readonly PluginEngineTranscriptMessage[],
  contextTokens: number,
): PluginOllamaMessage[] {
  const promptBudget = pluginEnginePromptCharacterBudget(contextTokens);
  const current = transcript.at(-1);

  if (!current || current.role !== 'user') {
    throw new Error('plugin-engine transcript must end with the current user message');
  }

  let suffixCharacters = systemPrompt.length;
  for (const message of transcript) suffixCharacters += messageCharacters(message);

  for (let index = 0; index < transcript.length; index += 1) {
    const message = transcript[index];

    if (message?.role === 'user' && suffixCharacters <= promptBudget) {
      return [
        { role: 'system', content: systemPrompt },
        ...transcript.slice(index).map((item) => ({ role: item.role, content: item.content })),
      ];
    }

    if (message) suffixCharacters -= messageCharacters(message);
  }

  throw new Error('plugin-engine turn exceeds the selected context; choose a larger context or shorter message');
}
