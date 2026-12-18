import { readFiniteNumber, readList, readRecord, readText } from '../../../../core/src/shared/field-readers.ts';
import type { Data } from '../../../../core/src/shared/field-readers.ts';
import { omitKeys } from '../../../../core/src/shared/objects.ts';
import { sameJson } from '../../shared/json-utils.ts';
import type { ApiResponseStep, ApiStreamHandlers } from '../api-protocol-types.ts';
import { parseToolArguments, streamError } from '../api-stream-utils.ts';
import type { ChatCompletionToolCall } from './types.ts';

/** Any other finish reason is a normal end. */
const STEP_STOP: ReadonlyMap<string, ApiResponseStep['stop']> = new Map([
  ['content_filter', 'refusal'],
  ['length', 'length'],
]);

export type CompletionStreamOptions = {
  label: string;
  handlers: ApiStreamHandlers;
  /** See ChatCompletionsAdapterOptions. */
  preserveReasoningDetails: boolean;
};

/** Puts one streamed completion together again, passing its text on while it arrives. */
export class CompletionStream {
  readonly #options: CompletionStreamOptions;
  readonly #toolCalls: ChatCompletionToolCall[] = [];
  readonly #usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  #text = '';
  #reasoning = '';
  #reasoningDetails: unknown[] = [];
  #finishReason = '';

  constructor(options: CompletionStreamOptions) {
    this.#options = options;
  }

  receive(event: Data): void {
    if (event.error) {
      throw streamError(this.#options.label, readText(readRecord(event.error).message) ?? 'the reply failed');
    }

    this.#countUsage(readRecord(event.usage));
    const choice = readRecord(readList(event.choices)[0]);
    this.#receiveDelta(readRecord(choice.delta));
    this.#finishReason = readText(choice.finish_reason) ?? this.#finishReason;
  }

  /** Providers repeat the totals so far, so the latest ones count. */
  #countUsage(usage: Data): void {
    const { inputTokens, outputTokens, cacheReadTokens } = this.#usage;
    this.#usage.inputTokens = readFiniteNumber(usage.prompt_tokens) ?? inputTokens;
    this.#usage.outputTokens = readFiniteNumber(usage.completion_tokens) ?? outputTokens;
    this.#usage.cacheReadTokens =
      readFiniteNumber(readRecord(usage.prompt_tokens_details).cached_tokens) ?? cacheReadTokens;
  }

  #receiveDelta(delta: Data): void {
    const text = readText(delta.content);
    const reasoning = readText(delta.reasoning_content);

    if (text) {
      this.#text += text;
      this.#options.handlers.text(text);
    }

    if (reasoning) {
      this.#reasoning += reasoning;
      // OpenRouter's chain-of-thought may be raw. Keep it only for the next tool request.
      if (!this.#options.preserveReasoningDetails) this.#options.handlers.thinking(reasoning);
    }

    if (this.#options.preserveReasoningDetails) {
      this.#reasoningDetails = mergeReasoningDetails(this.#reasoningDetails, readList(delta.reasoning_details));
    }

    for (const toolCallDelta of readList(delta.tool_calls)) this.#receiveToolCall(readRecord(toolCallDelta));
  }

  #receiveToolCall(delta: Data): void {
    const callIndex = readFiniteNumber(delta.index) ?? this.#toolCalls.length;
    const functionDelta = readRecord(delta.function);
    const toolCall = (this.#toolCalls[callIndex] ??= {
      id: '',
      type: 'function',
      function: { name: '', arguments: '' },
    });
    Object.assign(toolCall, omitKeys(delta, ['index', 'function']));
    const functionName = readText(functionDelta.name);
    if (functionName) toolCall.function.name = functionName;

    toolCall.function.arguments += argumentsFragment(functionDelta.arguments);
  }

  /** The finished message: what goes back in the next request, and what the turn does now. */
  finish(): { message: unknown; step: ApiResponseStep } {
    const { label } = this.#options;
    if (this.#finishReason === '') throw new Error(`${label}: the reply ended early.`);

    const toolCalls = this.#toolCalls
      .filter(Boolean)
      .map((toolCall, callIndex) => ({ ...toolCall, id: toolCall.id || `call_${callIndex}` }));
    const stop = STEP_STOP.get(this.#finishReason) ?? 'end';
    const { inputTokens, outputTokens, cacheReadTokens } = this.#usage;
    return {
      message: {
        role: 'assistant',
        content: this.#text,
        ...(this.#reasoning ? { reasoning_content: this.#reasoning } : {}),
        ...(this.#reasoningDetails.length > 0 ? { reasoning_details: this.#reasoningDetails } : {}),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      },
      step: {
        // A reply that was cut off or blocked may hold half a call, so nothing of it runs.
        toolCalls: stop === 'end' ? toolCalls.map(executableCall) : [],
        stop,
        inputTokens,
        outputTokens,
        usage: { inputTokens, outputTokens, ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}) },
        ...(stop === 'refusal' ? { notice: `${label} blocked this reply with its content filter.` } : {}),
      },
    };
  }
}

function executableCall({ id, function: call }: ChatCompletionToolCall) {
  return { id, name: call.name, arguments: parseToolArguments(call.arguments) };
}

/** A complete arguments object instead of a JSON fragment still has to become text. */
function argumentsFragment(value: unknown): string {
  if (!value) return '';

  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** Handles providers that repeat a cumulative detail array as well as one that sends new pieces. */
function mergeReasoningDetails(previous: unknown[], incoming: unknown[]): unknown[] {
  if (previous.length === 0 || incoming.length === 0) return previous.length === 0 ? [...incoming] : previous;

  if (incoming.length >= previous.length && sameJson(incoming.slice(0, previous.length), previous)) {
    return [...incoming];
  }

  if (previous.length >= incoming.length && sameJson(previous.slice(0, incoming.length), incoming)) return previous;

  return [...previous, ...incoming];
}
