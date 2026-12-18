import { createInterface } from 'node:readline';
import type { IncomingMessage } from 'node:http';
import { PARAGRAPH_BREAK } from '../provider-constants.ts';
import type { ModelCallReporter } from '../model-call-reporter.ts';
import type { ProviderEvent } from '../provider-types.ts';
import type { OllamaChunk, ToolCall } from './types.ts';

/** Thinking reaches the panel at most this often, in one piece. */
const THINKING_FLUSH_MS = 250;

export type ModelCall = {
  reporter: ModelCallReporter;
  contextWindowTokens: number;
  emit: (event: ProviderEvent) => void;
  /** The reply already has text from an earlier round, so new text starts a paragraph. */
  startsNewParagraph: boolean;
};

/** Reads one streamed answer of the model, passing it on to the panel while it arrives. */
export class ModelResponse {
  readonly #call: ModelCall;
  readonly toolCalls: ToolCall[] = [];
  text = '';
  thinking = '';
  readonly usage = { inputTokens: 0, outputTokens: 0 };
  #pendingThinking = '';
  #lastThinkingFlushAt = 0;

  constructor(call: ModelCall) {
    this.#call = call;
  }

  async read(httpResponse: IncomingMessage): Promise<void> {
    for await (const line of createInterface({ input: httpResponse, crlfDelay: Infinity })) {
      if (line.trim() !== '') this.#receive(JSON.parse(line) as OllamaChunk);
    }

    this.fail('incomplete_stream');
  }

  /** Reports the model call as failed, unless it already ended. */
  fail(error: string): void {
    const { reporter, contextWindowTokens } = this.#call;
    reporter.end({ ok: false, error, contextWindowTokens });
  }

  #receive(chunk: OllamaChunk): void {
    if (chunk.error) throw new Error(chunk.error);

    const { content, thinking, tool_calls: toolCalls } = chunk.message ?? {};
    if (thinking) this.#receiveThinking(thinking);
    if (content || toolCalls || chunk.done) this.#flushThinking();
    if (content) this.#receiveText(content);

    if (toolCalls) {
      this.#call.reporter.firstToken();
      this.toolCalls.push(...toolCalls);
    }

    if (chunk.done) this.#end(chunk);
  }

  /**
   * Local models send thinking one token at a time. It stays on this Mac, so the panel
   * shows it, but in a few updates a second: one event per token slowed Electron's stream.
   */
  #receiveThinking(thinking: string): void {
    this.#call.reporter.firstToken();
    this.thinking += thinking;
    this.#pendingThinking += thinking;
    if (Date.now() - this.#lastThinkingFlushAt >= THINKING_FLUSH_MS) this.#flushThinking();
  }

  #flushThinking(): void {
    if (this.#pendingThinking) this.#call.emit({ type: 'thinking.delta', text: this.#pendingThinking });

    this.#pendingThinking = '';
    this.#lastThinkingFlushAt = Date.now();
  }

  #receiveText(content: string): void {
    this.#call.reporter.firstToken();
    const { emit, startsNewParagraph } = this.#call;
    if (startsNewParagraph && this.text === '') emit({ type: 'text.delta', text: PARAGRAPH_BREAK });

    this.text += content;
    emit({ type: 'text.delta', text: content });
  }

  #end(chunk: OllamaChunk): void {
    const inputTokens = chunk.prompt_eval_count ?? 0;
    const outputTokens = chunk.eval_count ?? 0;
    this.usage.inputTokens += inputTokens;
    this.usage.outputTokens += outputTokens;
    const { reporter, contextWindowTokens, emit } = this.#call;
    reporter.end({
      ok: true,
      usage: { inputTokens, outputTokens },
      contextTokens: inputTokens,
      contextWindowTokens,
    });

    if (chunk.done_reason === 'length') {
      emit({
        type: 'notice',
        code: 'reply.truncated',
        message: 'The reply reached the context limit and was cut off.',
      });
    }
  }
}
