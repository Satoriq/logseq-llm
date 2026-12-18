import { NativeVisibleTextFilter, parseNativeAssistantText } from './native-chat-text.ts';
import { NATIVE_CHAT_MAX_NEW_TOKENS } from './native-models.ts';
import type { NativeChatGeneration, NativeGenerateOptions } from './native-chat-types.ts';
import { nativeError } from './transformers-runtime.ts';
import type { ChatTokenizer, StoppingCriteria, TransformersRuntime } from './transformers-runtime.ts';

/** One running generation: streamed visible text, token counting, interrupt and truncation. */

const MAX_REPLY_TOKENS = 4_096;

/** Progress is reported once per this many generated tokens. */
const TOKENS_PER_PROGRESS_REPORT = 8;

function replyTokenLimit(requested = NATIVE_CHAT_MAX_NEW_TOKENS): number {
  if (!Number.isSafeInteger(requested) || requested < 1 || requested > MAX_REPLY_TOKENS) {
    throw nativeError('invalid reply length limit');
  }

  return requested;
}

/** Wires one generation to its caller: create it just before the model runs, then `finish` with the raw output. */
export class GenerationRun {
  readonly maxNewTokens: number;
  readonly stop: StoppingCriteria;
  /** Absent when the model has no tokenizer to decode a stream with. */
  readonly streamer: unknown;
  readonly #options: NativeGenerateOptions;
  readonly #startedAt = Date.now();
  readonly #visibleText = new NativeVisibleTextFilter();
  #tokens = 0;
  #interrupted = false;

  constructor(runtime: TransformersRuntime, tokenizer: ChatTokenizer | undefined, options: NativeGenerateOptions) {
    this.maxNewTokens = replyTokenLimit(options.maxNewTokens);
    this.#options = options;
    this.stop = new runtime.InterruptableStoppingCriteria();
    options.onInterruptible?.(() => {
      this.#interrupted = true;
      this.stop.interrupt();
    });
    this.streamer = tokenizer ? this.#createStreamer(runtime, tokenizer) : undefined;
    this.#report(tokenizer ? 'generation:start' : 'generation:no-streamer');
  }

  finish(raw: string): NativeChatGeneration {
    this.#emit(this.#visibleText.flush());
    this.#report('generation:complete');
    const parsed = parseNativeAssistantText(raw);
    const isEmpty = parsed.text === '' && parsed.toolCalls.length === 0 && parsed.thinking === undefined;
    if (isEmpty && !this.#interrupted) throw nativeError('chat model returned no assistant message');

    return {
      ...parsed,
      ...(this.#isTruncated() ? { truncated: true } : {}),
      ...(this.#interrupted ? { interrupted: true } : {}),
    };
  }

  #isTruncated(): boolean {
    return !this.#interrupted && this.streamer !== undefined && this.#tokens >= this.maxNewTokens;
  }

  #createStreamer(runtime: TransformersRuntime, tokenizer: ChatTokenizer): unknown {
    return new runtime.TextStreamer(tokenizer, {
      skip_prompt: true,
      skip_special_tokens: true,
      callback_function: (text) => this.#emit(this.#visibleText.push(text)),
      token_callback_function: () => this.#countToken(),
    });
  }

  #emit(visible: string): void {
    if (visible !== '') this.#options.onText?.(visible);
  }

  #countToken(): void {
    this.#tokens += 1;
    if (this.#tokens === 1) this.#report('generation:first-token');
    else if (this.#tokens % TOKENS_PER_PROGRESS_REPORT === 0) this.#report('generation:token');
  }

  /** Only token counts go to progress: note and model text never reach the console. */
  #report(status: string): void {
    this.#options.onProgress?.({ status, tokens: this.#tokens, elapsedMs: Date.now() - this.#startedAt });
  }
}
