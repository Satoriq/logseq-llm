import { readFiniteNumber, readRecord, readText } from '../../../../core/src/shared/field-readers.ts';
import type { Data } from '../../../../core/src/shared/field-readers.ts';
import type { ApiResponseStep, ApiStreamHandlers, ApiToolCall } from '../api-protocol-types.ts';
import { parseToolArguments, streamError } from '../api-stream-utils.ts';
import type { AnthropicContentBlock } from './types.ts';

const REFUSAL = 'refusal';
const FALLBACK_NOTICE = 'A safety check declined this on the model you picked, so another Claude model answered.';

/** Any other stop reason is a normal end. */
const STEP_STOP: ReadonlyMap<string, ApiResponseStep['stop']> = new Map([
  [REFUSAL, 'refusal'],
  ['max_tokens', 'length'],
]);

/** Puts one streamed message together again, passing its text on while it arrives. */
export class AnthropicMessageStream {
  readonly #label: string;
  readonly #handlers: ApiStreamHandlers;
  readonly #blocks: AnthropicContentBlock[] = [];
  readonly #toolArguments = new Map<AnthropicContentBlock, string>();
  readonly #usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
  #stopReason = '';
  #refusalCategory = '';

  constructor(label: string, handlers: ApiStreamHandlers) {
    this.#label = label;
    this.#handlers = handlers;
  }

  receive(event: Data): void {
    switch (event.type) {
      case 'error':
        throw streamError(this.#label, readText(readRecord(event.error).message) ?? 'stream error');
      case 'message_start':
        this.#countInput(readRecord(readRecord(event.message).usage));
        break;
      case 'content_block_start':
        this.#startBlock(readRecord(event.content_block));
        break;
      case 'content_block_delta':
        this.#extendBlock(readRecord(event.delta));
        break;
      case 'message_delta':
        this.#receiveMessageDelta(event);
        break;
      default:
        // Pings, block ends and the end of the message add nothing.
        break;
    }
  }

  #countInput(usage: Data): void {
    const uncached = readFiniteNumber(usage.input_tokens) ?? 0;
    const cacheRead = readFiniteNumber(usage.cache_read_input_tokens) ?? 0;
    const cacheWrite = readFiniteNumber(usage.cache_creation_input_tokens) ?? 0;
    this.#usage.inputTokens += uncached + cacheRead + cacheWrite;
    this.#usage.cacheReadTokens += cacheRead;
    this.#usage.cacheWriteTokens += cacheWrite;
  }

  #startBlock(startedBlock: Data): void {
    const block: AnthropicContentBlock = { ...startedBlock, type: readText(startedBlock.type) ?? '' };
    this.#blocks.push(block);
    if (block.type === 'tool_use') this.#toolArguments.set(block, '');
  }

  #extendBlock(delta: Data): void {
    const block = this.#blocks.at(-1);
    if (!block) return;

    if (delta.type === 'text_delta') {
      this.#handlers.text(this.#appendText('text', delta.text));
    } else if (delta.type === 'thinking_delta') {
      this.#handlers.thinking(this.#appendText('thinking', delta.thinking));
    } else if (delta.type === 'signature_delta') {
      block.signature = delta.signature;
    } else if (delta.type === 'input_json_delta') {
      const fragment = readText(delta.partial_json) ?? '';
      this.#toolArguments.set(block, `${this.#toolArguments.get(block) ?? ''}${fragment}`);
    }
  }

  /** Adds a piece of text to one field of the open block, and returns that piece. */
  #appendText(field: 'text' | 'thinking', value: unknown): string {
    const block = this.#blocks.at(-1);
    const delta = readText(value) ?? '';
    if (block) block[field] = `${readText(block[field]) ?? ''}${delta}`;

    return delta;
  }

  #receiveMessageDelta(event: Data): void {
    const delta = readRecord(event.delta);
    this.#stopReason = readText(delta.stop_reason) ?? this.#stopReason;
    this.#refusalCategory = readText(readRecord(delta.stop_details).category) ?? this.#refusalCategory;
    this.#usage.outputTokens += readFiniteNumber(readRecord(event.usage).output_tokens) ?? 0;
  }

  /** The finished message: what goes back in the next request, and what the turn does now. */
  finish(): { content: AnthropicContentBlock[]; step: ApiResponseStep } {
    if (this.#stopReason === '') throw new Error(`${this.#label}: the reply ended early.`);

    const keptBlocks = responseBlocksAfterFallback(this.#blocks).filter(
      (block) => block.type !== 'fallback' && !(block.type === 'text' && !block.text),
    );
    const toolCalls = keptBlocks.filter((block) => block.type === 'tool_use').map((block) => this.#toolCallOf(block));
    const notice = this.#notice();
    const { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } = this.#usage;
    return {
      content: keptBlocks.map((block) => this.#withInput(block)),
      step: {
        toolCalls: this.#stopReason === REFUSAL ? [] : toolCalls,
        stop: STEP_STOP.get(this.#stopReason) ?? 'end',
        inputTokens,
        outputTokens,
        usage: {
          inputTokens,
          outputTokens,
          ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
          ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
        },
        ...(notice ? { notice } : {}),
      },
    };
  }

  #toolArgumentsOf(block: AnthropicContentBlock): unknown {
    return parseToolArguments(this.#toolArguments.get(block) ?? '');
  }

  #toolCallOf(block: AnthropicContentBlock): ApiToolCall {
    return {
      id: readText(block.id) ?? '',
      name: readText(block.name) ?? '',
      arguments: this.#toolArgumentsOf(block),
    };
  }

  /** A tool_use block has to go back with an object, even when the model's JSON was broken. */
  #withInput(block: AnthropicContentBlock): AnthropicContentBlock {
    if (block.type !== 'tool_use') return block;

    const input = this.#toolArgumentsOf(block);
    return { ...block, input: input !== null && typeof input === 'object' ? input : {} };
  }

  #notice(): string | undefined {
    if (this.#stopReason === REFUSAL) {
      return `Claude declined this request${this.#refusalCategory ? ` (${this.#refusalCategory})` : ''}.`;
    }

    return this.#blocks.some((block) => block.type === 'fallback') ? FALLBACK_NOTICE : undefined;
  }
}

/** After a fallback, what the declined model did before it doesn't go back, and doesn't run. */
function responseBlocksAfterFallback(responseBlocks: AnthropicContentBlock[]): AnthropicContentBlock[] {
  const fallbackBlockIndex = responseBlocks.findLastIndex((contentBlock) => contentBlock.type === 'fallback');
  if (fallbackBlockIndex === -1) return responseBlocks;

  const textBeforeFallback = responseBlocks
    .slice(0, fallbackBlockIndex)
    .filter((contentBlock) => contentBlock.type === 'text');
  return [...textBeforeFallback, ...responseBlocks.slice(fallbackBlockIndex + 1)];
}
