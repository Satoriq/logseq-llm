import { isRecord } from '../../../../core/src/shared/guards.ts';
import { pluginEnginePromptCharacterBudget } from '../turn-runner/transcript.ts';
import type { PluginOllamaToolCall, PluginOllamaToolRoundMessage } from '../ollama/types.ts';

/** The growing transcript of one tool-using turn, kept inside the model's prompt budget. */

/** The model sees this marker, never an omitted graph result, when old context is dropped. */
export const PLUGIN_ENGINE_DROPPED_TOOL_RESULT =
  '[This result was dropped to fit the context. Read it again if you still need it.]';

function toolCallsOf(message: PluginOllamaToolRoundMessage): readonly PluginOllamaToolCall[] | undefined {
  return message.role === 'assistant' && 'toolCalls' in message ? message.toolCalls : undefined;
}

function copyToolCalls(toolCalls: readonly PluginOllamaToolCall[]): PluginOllamaToolCall[] {
  return toolCalls.map((toolCall) => {
    let serialized: string | undefined;

    try {
      serialized = JSON.stringify(toolCall.function.arguments);
    } catch {
      throw new Error('plugin-engine tool transcript contains unserializable call arguments');
    }

    if (typeof serialized !== 'string') {
      throw new Error('plugin-engine tool transcript contains invalid call arguments');
    }

    const argumentsRecord: unknown = JSON.parse(serialized);
    if (!isRecord(argumentsRecord)) throw new Error('plugin-engine tool transcript contains invalid call arguments');

    return { function: { name: toolCall.function.name, arguments: argumentsRecord } };
  });
}

/** Gives every injected model port an immutable-by-convention request snapshot. */
export function snapshotToolRoundMessages(
  messages: readonly PluginOllamaToolRoundMessage[],
): PluginOllamaToolRoundMessage[] {
  return messages.map((message) => {
    if (message.role === 'tool') return { role: 'tool', content: message.content, toolName: message.toolName };

    const toolCalls = toolCallsOf(message);

    if (toolCalls) {
      return {
        role: 'assistant',
        content: message.content,
        ...(message.thinking === undefined ? {} : { thinking: message.thinking }),
        toolCalls: copyToolCalls(toolCalls),
      };
    }

    return {
      role: message.role,
      content: message.content,
      ...(message.thinking === undefined ? {} : { thinking: message.thinking }),
    };
  });
}

function thinkingOf(message: PluginOllamaToolRoundMessage): string | undefined {
  return 'thinking' in message ? message.thinking : undefined;
}

function messageCharacters(message: PluginOllamaToolRoundMessage): number {
  const thinking = thinkingOf(message)?.length ?? 0;
  const toolName = 'toolName' in message ? message.toolName.length : 0;
  const toolCalls = toolCallsOf(message);
  let toolCallCharacters = 0;

  if (toolCalls) {
    try {
      const serialized = JSON.stringify(toolCalls);
      if (typeof serialized !== 'string') throw new Error();

      toolCallCharacters = serialized.length;
    } catch {
      throw new Error('plugin-engine tool transcript contains unserializable calls');
    }
  }

  return message.content.length + thinking + toolName + toolCallCharacters;
}

function transcriptCharacters(messages: readonly PluginOllamaToolRoundMessage[]): number {
  return messages.reduce((total, message) => total + messageCharacters(message), 0);
}

function assertTurnBoundary(messages: readonly PluginOllamaToolRoundMessage[], currentTurnStartIndex: number): void {
  const isInside =
    Array.isArray(messages) &&
    Number.isSafeInteger(currentTurnStartIndex) &&
    currentTurnStartIndex >= 1 &&
    currentTurnStartIndex < messages.length;
  if (!isInside) throw new Error('plugin-engine tool transcript has an invalid current-turn boundary');
}

/** Replaces tool results with the marker, oldest first, until the budget fits. The newest one stays. */
function dropOldToolResults(messages: readonly PluginOllamaToolRoundMessage[], promptBudget: number): void {
  const oldToolResults = messages
    .filter((message) => message.role === 'tool' && message.content !== PLUGIN_ENGINE_DROPPED_TOOL_RESULT)
    .slice(0, -1);

  for (const result of oldToolResults) {
    if (transcriptCharacters(messages) <= promptBudget) return;

    result.content = PLUGIN_ENGINE_DROPPED_TOOL_RESULT;
  }
}

/**
 * Keeps a future tool transcript inside the same conservative local-model
 * prompt budget as text turns. It first removes durable history after the
 * system message, then replaces old tool-result text with a content-free
 * marker. The system prompt, current turn and newest tool result are retained.
 */
export function boundPluginEngineToolRoundTranscript(
  messages: PluginOllamaToolRoundMessage[],
  currentTurnStartIndex: number,
  contextTokens: number,
): number {
  assertTurnBoundary(messages, currentTurnStartIndex);
  const promptBudget = pluginEnginePromptCharacterBudget(contextTokens);
  let retainedStartIndex = currentTurnStartIndex;

  while (transcriptCharacters(messages) > promptBudget && retainedStartIndex > 1) {
    messages.splice(1, 1);
    retainedStartIndex -= 1;
  }

  dropOldToolResults(messages, promptBudget);

  if (transcriptCharacters(messages) > promptBudget) {
    throw new Error(
      'plugin-engine tool transcript exceeds the selected context; choose a larger context or smaller tool result',
    );
  }

  return retainedStartIndex;
}
