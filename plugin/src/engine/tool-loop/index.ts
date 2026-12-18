import { pluginEnginePromptCharacterBudget } from '../turn-runner/transcript.ts';
import type {
  PluginOllamaMessage,
  PluginOllamaToolCall,
  PluginOllamaToolDefinition,
  PluginOllamaToolRoundCompletion,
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
import { CONTROL_CHARACTER } from '../../../../core/src/shared/text-patterns.ts';
import { omitUndefined } from '../../../../core/src/shared/objects.ts';
import { snapshotToolRoundMessages, boundPluginEngineToolRoundTranscript } from './tool-transcript.ts';

export { PLUGIN_ENGINE_DROPPED_TOOL_RESULT, boundPluginEngineToolRoundTranscript } from './tool-transcript.ts';

export type {
  PluginEngineToolLoopInput,
  PluginEngineToolLoopOptions,
  PluginEngineToolLoopPort,
  PluginEngineToolLoopResult,
  PluginEngineToolRoundOllamaPort,
  PluginEngineToolRunnerPort,
} from './types.ts';

const MAX_ID_LENGTH = 200;

function abortError(): Error {
  const error = new Error('The request was aborted.');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

function validLimit(value: number | undefined): number {
  if (value === undefined) return Infinity;
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('The tool limit must be a positive integer.');

  return value;
}

function assertId(value: unknown, subject: string): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.length > MAX_ID_LENGTH ||
    CONTROL_CHARACTER.test(value)
  ) {
    throw new Error(`plugin-engine tool loop ${subject} is invalid`);
  }
}

export function toolSchemas(tools: readonly ToolDef[]): PluginOllamaToolDefinition[] {
  if (!Array.isArray(tools) || tools.length === 0) {
    throw new Error(`plugin-engine tool loop requires at least one offered tool`);
  }

  const names = new Set<string>();
  return tools.map((tool: ToolDef, index) => {
    if (
      !tool ||
      typeof tool.name !== 'string' ||
      typeof tool.description !== 'string' ||
      !tool.inputSchema ||
      typeof tool.inputSchema !== 'object' ||
      Array.isArray(tool.inputSchema)
    ) {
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
  if (!Array.isArray(messages) || messages.length < 2) {
    throw new Error('plugin-engine tool loop needs a bounded system prompt and current text message');
  }

  const copied = messages.map((message: PluginOllamaMessage, index) => {
    if (
      !message ||
      (message.role !== 'system' && message.role !== 'user' && message.role !== 'assistant') ||
      typeof message.content !== 'string' ||
      (message.thinking !== undefined && typeof message.thinking !== 'string')
    ) {
      throw new Error(`plugin-engine tool loop message ${index + 1} is invalid`);
    }

    return {
      role: message.role,
      content: message.content,
      ...(message.thinking === undefined ? {} : { thinking: message.thinking }),
    };
  });

  if (copied[0]?.role !== 'system' || copied.at(-1)?.role !== 'user') {
    throw new Error(
      'plugin-engine tool loop transcript must start with system text and end with the current user text',
    );
  }

  return copied;
}

function appendText(current: string, addition: string | undefined): string {
  if (!addition) return current;

  return current === '' ? addition : `${current}\n\n${addition}`;
}

function addTokens(total: number | undefined, tokens: number | undefined): number | undefined {
  return tokens === undefined ? total : (total ?? 0) + tokens;
}

function addUsage(total: PluginOllamaUsage, usage: PluginOllamaUsage | undefined): PluginOllamaUsage {
  return omitUndefined({
    inputTokens: addTokens(total.inputTokens, usage?.inputTokens),
    outputTokens: addTokens(total.outputTokens, usage?.outputTokens),
  });
}

function nonEmptyUsage(usage: PluginOllamaUsage): PluginOllamaUsage | undefined {
  return usage.inputTokens === undefined && usage.outputTokens === undefined ? undefined : usage;
}

function assertToolResult(value: unknown): asserts value is ToolResult {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof (value as ToolResult).text !== 'string' ||
    typeof (value as ToolResult).isError !== 'boolean'
  ) {
    throw new Error('plugin-engine tool runner returned an invalid result');
  }

  const images = (value as ToolResult).images;

  if (images !== undefined && (!Array.isArray(images) || images.length > 0)) {
    throw new Error('plugin-engine buffered Ollama tool rounds cannot carry image results');
  }
}

function assertLoopInput(input: PluginEngineToolLoopInput): void {
  if (!input || typeof input !== 'object') throw new Error('plugin-engine tool loop input must be an object');

  assertId(input.chatId, 'chat id');
  assertId(input.turnId, 'turn id');

  if (input.locality !== 'local' && input.locality !== 'cloud') {
    throw new Error('plugin-engine tool loop locality is invalid');
  }

  if (!input.signal || typeof input.signal.aborted !== 'boolean') {
    throw new Error('plugin-engine tool loop needs an AbortSignal');
  }

  throwIfAborted(input.signal);
  pluginEnginePromptCharacterBudget(input.contextTokens);
}

/** One turn's transcript and what its model rounds have produced so far. */
class LoopProgress {
  readonly #messages: PluginOllamaToolRoundMessage[];
  readonly #contextTokens: number;
  #currentTurnStart: number;
  #text = '';
  #thinking = '';
  #usage: PluginOllamaUsage = {};
  calls = 0;

  constructor(messages: readonly PluginOllamaMessage[], contextTokens: number) {
    this.#messages = copyInitialMessages(messages);
    this.#contextTokens = contextTokens;
    this.#currentTurnStart = this.#messages.length - 1;
    this.fitToContext();
  }

  fitToContext(): void {
    this.#currentTurnStart = boundPluginEngineToolRoundTranscript(
      this.#messages,
      this.#currentTurnStart,
      this.#contextTokens,
    );
  }

  snapshot(): PluginOllamaToolRoundMessage[] {
    return snapshotToolRoundMessages(this.#messages);
  }

  addCompletion(completion: PluginOllamaToolRoundCompletion): void {
    this.#text = appendText(this.#text, completion.text);
    this.#thinking = appendText(this.#thinking, completion.thinking);
    this.#usage = addUsage(this.#usage, completion.usage);
  }

  /** The model's calls join the transcript only once they are accepted. */
  addCalls({ text, thinking, toolCalls }: PluginOllamaToolRoundCompletion): void {
    this.#messages.push({ role: 'assistant', content: text, ...omitUndefined({ thinking }), toolCalls });
  }

  addToolResult(toolName: string, content: string): void {
    this.calls += 1;
    this.#messages.push({ role: 'tool', toolName, content });
  }

  finalCompletion(doneReason: PluginOllamaToolRoundCompletion['doneReason']): PluginOllamaToolRoundCompletion {
    const thinking = this.#thinking === '' ? undefined : this.#thinking;
    return {
      text: this.#text,
      ...omitUndefined({ thinking, doneReason, usage: nonEmptyUsage(this.#usage) }),
      toolCalls: [],
    };
  }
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
    if (
      !options ||
      !options.ollama ||
      typeof options.ollama.completeToolRound !== 'function' ||
      !options.tools ||
      typeof options.tools.toolsFor !== 'function' ||
      typeof options.tools.call !== 'function'
    ) {
      throw new Error('plugin-engine tool loop requires buffered Ollama and reviewed tool-runner ports');
    }

    this.#ollama = options.ollama;
    this.#tools = options.tools;

    if (options.beforeRun !== undefined && typeof options.beforeRun !== 'function') {
      throw new Error('plugin-engine tool loop preflight must be a function');
    }

    this.#beforeRun = options.beforeRun;
    this.#allowWrites = options.allowWrites === true;
    this.#maxRounds = validLimit(options.maxRounds);
    this.#maxCalls = validLimit(options.maxCalls);
  }

  async run(input: PluginEngineToolLoopInput): Promise<PluginEngineToolLoopResult> {
    assertLoopInput(input);
    const progress = new LoopProgress(input.messages, input.contextTokens);
    await this.#beforeRun?.();

    // Editor actions are UI-only and are already restricted to interactive
    // panel turns by ToolRunner. They are as safe to offer as reads; only
    // graph writes need the explicit native-write opt-in.
    const offeredTools = (await this.#tools.toolsFor(input.locality, input.mode)).filter(
      (tool) => tool.kind !== 'write' || this.#allowWrites,
    );
    throwIfAborted(input.signal);
    const schemas = toolSchemas(offeredTools);

    for (let round = 1; round <= this.#maxRounds; round += 1) {
      const completion = await this.#completeRound(input, progress, schemas);

      if (completion.toolCalls.length === 0) {
        return { completion: progress.finalCompletion(completion.doneReason), rounds: round, calls: progress.calls };
      }

      this.#assertCallsAllowed(completion, { round, calls: progress.calls, schemas });
      progress.addCalls(completion);
      for (const toolCall of completion.toolCalls) await this.#runCall(input, progress, toolCall);

      progress.fitToContext();
    }

    throw new Error('plugin-engine tool loop did not finish');
  }

  async #completeRound(
    input: PluginEngineToolLoopInput,
    progress: LoopProgress,
    tools: PluginOllamaToolDefinition[],
  ): Promise<PluginOllamaToolRoundCompletion> {
    throwIfAborted(input.signal);
    const completion = await this.#ollama.completeToolRound({
      model: input.model,
      messages: progress.snapshot(),
      tools,
      contextTokens: input.contextTokens,
      ...omitUndefined({ effort: input.effort }),
      signal: input.signal,
    });
    throwIfAborted(input.signal);
    progress.addCompletion(completion);
    return completion;
  }

  #assertCallsAllowed(
    { doneReason, toolCalls }: PluginOllamaToolRoundCompletion,
    { round, calls, schemas }: { round: number; calls: number; schemas: readonly PluginOllamaToolDefinition[] },
  ): void {
    if (doneReason === 'length') {
      throw new Error('plugin-engine tool loop refuses calls from a length-limited model response');
    }

    if (round === this.#maxRounds) {
      throw new Error(`plugin-engine tool loop reached its ${this.#maxRounds}-round limit`);
    }

    if (calls + toolCalls.length > this.#maxCalls) {
      throw new Error(`plugin-engine tool loop reached its ${this.#maxCalls}-call limit`);
    }

    const offeredNames = new Set(schemas.map((tool) => tool.function.name));

    if (toolCalls.some((toolCall) => !offeredNames.has(toolCall.function.name))) {
      throw new Error('plugin-engine tool loop refused a call that was not offered');
    }
  }

  async #runCall(
    input: PluginEngineToolLoopInput,
    progress: LoopProgress,
    toolCall: PluginOllamaToolCall,
  ): Promise<void> {
    throwIfAborted(input.signal);
    const { name, arguments: callArguments } = toolCall.function;
    const toolResult = await this.#tools.call(name, callArguments, {
      locality: input.locality,
      chatId: input.chatId,
      turnId: input.turnId,
      ...omitUndefined({ mode: input.mode }),
      signal: input.signal,
    });
    assertToolResult(toolResult);
    throwIfAborted(input.signal);
    progress.addToolResult(name, toolResult.text);
  }
}
