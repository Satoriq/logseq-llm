import type { PluginOllamaCompletion, PluginOllamaEventContext, PluginOllamaProviderEvent } from './types.ts';
import { CONTROL_CHARACTER } from '../../../../core/src/shared/text-patterns.ts';

const ANY_WHITESPACE = /\s/u;
const CLOUD_MODEL_SUFFIX = /[:-]cloud$/i;

export type {
  PluginOllamaChatRequest,
  PluginOllamaCompletion,
  PluginOllamaEffort,
  PluginOllamaEventContext,
  PluginOllamaMessage,
  PluginOllamaModel,
  PluginOllamaProviderEvent,
  PluginOllamaToolCall,
  PluginOllamaToolDefinition,
  PluginOllamaToolRoundMessage,
  PluginOllamaToolRoundCompletion,
  PluginOllamaToolRoundRequest,
  PluginOllamaUsage,
} from './types.ts';

const MAX_CALL_ID_CHARS = 200;

/**
 * Shared provider-event helpers for the plugin engine's turn runner. The
 * dormant direct-Ollama network client that used to live here was removed:
 * browser-local chat runs on the Hugging Face WebGPU worker, and Ollama is
 * reached through the optional Bridge. The `PluginOllama*` type names remain
 * the engine's provider-neutral request/response vocabulary.
 */
const MAX_MODEL_ID_LENGTH = 256;
const MAX_CONTEXT_TOKENS = 262_144;

function assertModelId(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_MODEL_ID_LENGTH ||
    value.trim() !== value ||
    CONTROL_CHARACTER.test(value) ||
    ANY_WHITESPACE.test(value)
  ) {
    throw new Error('Ollama model id is invalid.');
  }
}

function assertContextTokens(value: unknown): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > MAX_CONTEXT_TOKENS) {
    throw new Error(`Ollama context must be an integer from 1 to ${MAX_CONTEXT_TOKENS}`);
  }
}

function assertEventContext(value: PluginOllamaEventContext): void {
  if (
    typeof value.callId !== 'string' ||
    value.callId.trim() === '' ||
    value.callId.length > MAX_CALL_ID_CHARS ||
    CONTROL_CHARACTER.test(value.callId)
  ) {
    throw new Error('Ollama call id is invalid.');
  }

  assertModelId(value.model);
  assertContextTokens(value.contextTokens);
}

/** Cloud tags are never offered by the existing bridge and stay refused in the plugin. */
export function isPluginOllamaCloudModel(name: string): boolean {
  return CLOUD_MODEL_SUFFIX.test(name);
}

/** The model-start event emitted before a buffered completion. */
export function pluginOllamaModelStartEvent(context: PluginOllamaEventContext): PluginOllamaProviderEvent {
  assertEventContext(context);
  return {
    type: 'model.start',
    callId: context.callId,
    operation: 'chat',
    provider: 'ollama',
    model: context.model,
    contextWindowTokens: context.contextTokens,
  };
}

/**
 * Converts one buffered result into the normal provider event vocabulary. A
 * future TurnRunner emits the start event before `complete`, then these events
 * after it resolves; no streaming contract is claimed here.
 */
export function pluginOllamaCompletionEvents(
  completion: PluginOllamaCompletion,
  context: PluginOllamaEventContext,
): PluginOllamaProviderEvent[] {
  assertEventContext(context);
  const events: PluginOllamaProviderEvent[] = [];
  if (completion.thinking || completion.text) events.push({ type: 'model.first_token', callId: context.callId });
  if (completion.thinking) events.push({ type: 'thinking.delta', text: completion.thinking });
  if (completion.text) events.push({ type: 'text.delta', text: completion.text });

  events.push({
    type: 'model.end',
    callId: context.callId,
    ok: true,
    ...(completion.usage === undefined ? {} : { usage: { ...completion.usage } }),
    ...(completion.usage?.inputTokens === undefined ? {} : { contextTokens: completion.usage.inputTokens }),
    contextWindowTokens: context.contextTokens,
  });

  if (completion.doneReason === 'length') {
    events.push({ type: 'notice', message: 'The reply reached the context limit and was cut off.' });
  }

  return events;
}
