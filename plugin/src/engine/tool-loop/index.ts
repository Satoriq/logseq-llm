import { pluginEnginePromptCharacterBudget } from '../turn-runner/transcript.ts';
import type {
  PluginOllamaMessage,
  PluginOllamaToolCall,
  PluginOllamaToolDefinition,
  PluginOllamaToolRoundMessage,
  PluginOllamaUsage,
} from '../ollama/types.ts';
import type { ToolDef, ToolResult } from '../tool-runner/index.ts';
import type {
  PluginEngineToolLoopInput,
  PluginEngineToolLoopOptions,
  PluginEngineToolLoopResult,
  PluginEngineToolRoundOllamaPort,
  PluginEngineToolRunnerPort,
} from './types.ts';

export type {
  PluginEngineToolLoopInput,
  PluginEngineToolLoopOptions,
  PluginEngineToolLoopPort,
  PluginEngineToolLoopResult,
  PluginEngineToolRoundOllamaPort,
  PluginEngineToolRunnerPort,
} from './types.ts';

/** A finite guard against a malfunctioning model repeatedly asking for tools. */
export const PLUGIN_ENGINE_TOOL_LOOP_MAX_ROUNDS = 16;
/** The total reviewed tool-call cap for one explicit future engine turn. */
export const PLUGIN_ENGINE_TOOL_LOOP_MAX_CALLS = 128;
/** The model sees this marker, never an omitted graph result, when old context is dropped. */
export const PLUGIN_ENGINE_DROPPED_TOOL_RESULT = '[This result was dropped to fit the context. Read it again if you still need it.]';

const MAX_TOOL_DEFINITIONS = 32;
const MAX_ID_LENGTH = 200;

function abortError(): Error {
  const error = new Error('The request was aborted.');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

function validLimit(value: number | undefined, fallback: number, label: string, maximum: number): number {
  const limit = value ?? fallback;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > maximum) throw new Error(`${label} must be an integer from 1 to ${maximum}`);
  return limit;
}

function assertId(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_ID_LENGTH || /[\u0000-\u001F\u007F]/u.test(value)) {
    throw new Error(`plugin-engine tool loop ${label} is invalid`);
  }
}

function toolCallsOf(message: PluginOllamaToolRoundMessage): readonly PluginOllamaToolCall[] | undefined {
  return message.role === 'assistant' && 'toolCalls' in message ? message.toolCalls : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function copyToolCalls(toolCalls: readonly PluginOllamaToolCall[]): PluginOllamaToolCall[] {
  return toolCalls.map((toolCall) => {
    let serialized: string | undefined;
    try {
      serialized = JSON.stringify(toolCall.function.arguments);
    } catch {
      throw new Error('plugin-engine tool transcript contains unserializable call arguments');
    }
    if (typeof serialized !== 'string') throw new Error('plugin-engine tool transcript contains invalid call arguments');
    const argumentsRecord: unknown = JSON.parse(serialized);
    if (!isRecord(argumentsRecord)) throw new Error('plugin-engine tool transcript contains invalid call arguments');
    return { function: { name: toolCall.function.name, arguments: argumentsRecord } };
  });
}

/** Gives every injected model port an immutable-by-convention request snapshot. */
function snapshotToolRoundMessages(messages: readonly PluginOllamaToolRoundMessage[]): PluginOllamaToolRoundMessage[] {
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
  if (!Array.isArray(messages) || messages.length === 0 || !Number.isSafeInteger(currentTurnStartIndex) || currentTurnStartIndex < 1 || currentTurnStartIndex >= messages.length) {
    throw new Error('plugin-engine tool transcript has an invalid current-turn boundary');
  }
  const promptBudget = pluginEnginePromptCharacterBudget(contextTokens);
  let retainedStartIndex = currentTurnStartIndex;
  while (transcriptCharacters(messages) > promptBudget && retainedStartIndex > 1) {
    messages.splice(1, 1);
    retainedStartIndex -= 1;
  }
  const oldToolResults = messages.filter((message) => message.role === 'tool' && message.content !== PLUGIN_ENGINE_DROPPED_TOOL_RESULT).slice(0, -1);
  for (const result of oldToolResults) {
    if (transcriptCharacters(messages) <= promptBudget) break;
    result.content = PLUGIN_ENGINE_DROPPED_TOOL_RESULT;
  }
  if (transcriptCharacters(messages) > promptBudget) {
    throw new Error('plugin-engine tool transcript exceeds the selected context; choose a larger context or smaller tool result');
  }
  return retainedStartIndex;
}

function toolSchemas(tools: readonly ToolDef[]): PluginOllamaToolDefinition[] {
  if (!Array.isArray(tools) || tools.length === 0 || tools.length > MAX_TOOL_DEFINITIONS) {
    throw new Error(`plugin-engine tool loop requires from 1 to ${MAX_TOOL_DEFINITIONS} offered tools`);
  }
  const names = new Set<string>();
  return tools.map((tool, index) => {
    if (!tool || typeof tool.name !== 'string' || typeof tool.description !== 'string' || !tool.inputSchema || typeof tool.inputSchema !== 'object' || Array.isArray(tool.inputSchema)) {
      throw new Error(`plugin-engine offered tool ${index + 1} is invalid`);
    }
    if (names.has(tool.name)) throw new Error(`plugin-engine offered tool ${index + 1} duplicates an earlier name`);
    names.add(tool.name);
    return {
      type: 'function',
      function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
    };
  });
}

function copyInitialMessages(messages: readonly PluginOllamaMessage[]): PluginOllamaToolRoundMessage[] {
  if (!Array.isArray(messages) || messages.length < 2 || messages.length > 10_000) throw new Error('plugin-engine tool loop needs a bounded system prompt and current text message');
  const copied = messages.map((message, index) => {
    if (!message || (message.role !== 'system' && message.role !== 'user' && message.role !== 'assistant') || typeof message.content !== 'string' || (message.thinking !== undefined && typeof message.thinking !== 'string')) {
      throw new Error(`plugin-engine tool loop message ${index + 1} is invalid`);
    }
    return {
      role: message.role,
      content: message.content,
      ...(message.thinking === undefined ? {} : { thinking: message.thinking }),
    };
  });
  if (copied[0]?.role !== 'system' || copied.at(-1)?.role !== 'user') throw new Error('plugin-engine tool loop transcript must start with system text and end with the current user text');
  return copied;
}

function appendText(current: string, next: string | undefined): string {
  if (!next) return current;
  return current === '' ? next : current + '\n\n' + next;
}

function addUsage(total: PluginOllamaUsage, usage: PluginOllamaUsage | undefined): void {
  if (usage?.inputTokens !== undefined) total.inputTokens = (total.inputTokens ?? 0) + usage.inputTokens;
  if (usage?.outputTokens !== undefined) total.outputTokens = (total.outputTokens ?? 0) + usage.outputTokens;
}

function nonEmptyUsage(usage: PluginOllamaUsage): PluginOllamaUsage | undefined {
  return usage.inputTokens === undefined && usage.outputTokens === undefined ? undefined : usage;
}

function assertToolResult(value: unknown): asserts value is ToolResult {
  if (!value || typeof value !== 'object' || typeof (value as ToolResult).text !== 'string' || typeof (value as ToolResult).isError !== 'boolean') {
    throw new Error('plugin-engine tool runner returned an invalid result');
  }
  const images = (value as ToolResult).images;
  if (images !== undefined && (!Array.isArray(images) || images.length > 0)) throw new Error('plugin-engine buffered Ollama tool rounds cannot carry image results');
}

/**
 * A deliberately unconstructed local-model tool coordinator. It never creates
 * tools or a runner: a caller must inject the reviewed ToolRunner that owns
 * every graph/privacy/audit side effect. Writes require an explicit opt-in.
 */
export class PluginEngineToolLoop {
  readonly #ollama: PluginEngineToolRoundOllamaPort;
  readonly #tools: PluginEngineToolRunnerPort;
  readonly #beforeRun: (() => Promise<void>) | undefined;
  readonly #allowWrites: boolean;
  readonly #maxRounds: number;
  readonly #maxCalls: number;

  constructor(options: PluginEngineToolLoopOptions) {
    if (!options || !options.ollama || typeof options.ollama.completeToolRound !== 'function' || !options.tools || typeof options.tools.toolsFor !== 'function' || typeof options.tools.call !== 'function') {
      throw new Error('plugin-engine tool loop requires buffered Ollama and reviewed tool-runner ports');
    }
    this.#ollama = options.ollama;
    this.#tools = options.tools;
    if (options.beforeRun !== undefined && typeof options.beforeRun !== 'function') throw new Error('plugin-engine tool loop preflight must be a function');
    this.#beforeRun = options.beforeRun;
    this.#allowWrites = options.allowWrites === true;
    this.#maxRounds = validLimit(options.maxRounds, PLUGIN_ENGINE_TOOL_LOOP_MAX_ROUNDS, 'plugin-engine tool loop rounds', 64);
    this.#maxCalls = validLimit(options.maxCalls, PLUGIN_ENGINE_TOOL_LOOP_MAX_CALLS, 'plugin-engine tool loop calls', 512);
  }

  async run(input: PluginEngineToolLoopInput): Promise<PluginEngineToolLoopResult> {
    if (!input || typeof input !== 'object') throw new Error('plugin-engine tool loop input must be an object');
    assertId(input.chatId, 'chat id');
    assertId(input.turnId, 'turn id');
    if (input.locality !== 'local' && input.locality !== 'cloud') throw new Error('plugin-engine tool loop locality is invalid');
    if (!input.signal || typeof input.signal.aborted !== 'boolean') throw new Error('plugin-engine tool loop needs an AbortSignal');
    throwIfAborted(input.signal);
    pluginEnginePromptCharacterBudget(input.contextTokens);
    const messages = copyInitialMessages(input.messages);
    let currentTurnStartIndex = messages.length - 1;
    currentTurnStartIndex = boundPluginEngineToolRoundTranscript(messages, currentTurnStartIndex, input.contextTokens);
    await this.#beforeRun?.();

    // Editor actions are UI-only and are already restricted to interactive
    // panel turns by ToolRunner. They are as safe to offer as reads; only
    // graph writes need the explicit native-write opt-in.
    const offeredTools = (await this.#tools.toolsFor(input.locality, input.mode)).filter((tool) => tool.kind !== 'write' || this.#allowWrites);
    throwIfAborted(input.signal);
    const schemas = toolSchemas(offeredTools);
    const offeredToolNames = new Set(schemas.map((tool) => tool.function.name));
    let text = '';
    let thinking = '';
    let calls = 0;
    const usage: PluginOllamaUsage = {};

    for (let round = 1; round <= this.#maxRounds; round += 1) {
      throwIfAborted(input.signal);
      const completion = await this.#ollama.completeToolRound({
        model: input.model,
        messages: snapshotToolRoundMessages(messages),
        tools: schemas,
        contextTokens: input.contextTokens,
        ...(input.effort === undefined ? {} : { effort: input.effort }),
        signal: input.signal,
      });
      throwIfAborted(input.signal);
      text = appendText(text, completion.text);
      thinking = appendText(thinking, completion.thinking);
      addUsage(usage, completion.usage);

      if (completion.toolCalls.length === 0) {
        return {
          completion: {
            text,
            ...(thinking === '' ? {} : { thinking }),
            ...(completion.doneReason === undefined ? {} : { doneReason: completion.doneReason }),
            ...(nonEmptyUsage(usage) === undefined ? {} : { usage: nonEmptyUsage(usage) }),
            toolCalls: [],
          },
          rounds: round,
          calls,
        };
      }
      if (completion.doneReason === 'length') throw new Error('plugin-engine tool loop refuses calls from a length-limited model response');
      if (round === this.#maxRounds) throw new Error(`plugin-engine tool loop reached its ${this.#maxRounds}-round limit`);
      if (calls + completion.toolCalls.length > this.#maxCalls) throw new Error(`plugin-engine tool loop reached its ${this.#maxCalls}-call limit`);
      if (completion.toolCalls.some((toolCall) => !offeredToolNames.has(toolCall.function.name))) {
        throw new Error('plugin-engine tool loop refused a call that was not offered');
      }

      messages.push({
        role: 'assistant',
        content: completion.text,
        ...(completion.thinking === undefined ? {} : { thinking: completion.thinking }),
        toolCalls: completion.toolCalls,
      });
      for (const toolCall of completion.toolCalls) {
        throwIfAborted(input.signal);
        const toolResult = await this.#tools.call(toolCall.function.name, toolCall.function.arguments, {
          locality: input.locality,
          chatId: input.chatId,
          turnId: input.turnId,
          ...(input.mode === undefined ? {} : { mode: input.mode }),
          signal: input.signal,
        });
        assertToolResult(toolResult);
        throwIfAborted(input.signal);
        calls += 1;
        messages.push({ role: 'tool', toolName: toolCall.function.name, content: toolResult.text });
      }
      currentTurnStartIndex = boundPluginEngineToolRoundTranscript(messages, currentTurnStartIndex, input.contextTokens);
    }
    throw new Error('plugin-engine tool loop did not finish');
  }
}
