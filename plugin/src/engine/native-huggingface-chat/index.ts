import type { PromptView } from '../../../../core/src/contracts/prompt-view.ts';
import { errorMessage } from '../../../../core/src/shared/errors.ts';
import {
  nativeChatModel,
  NATIVE_CHAT_MAX_PROMPT_TOKENS,
  NATIVE_CHAT_MODEL,
  NATIVE_CHAT_MODELS,
} from '../gpu/native-huggingface-runtime.ts';
import type {
  NativeChatGeneration,
  NativeChatImage,
  NativeChatMessage,
  NativeChatPrompt,
  NativeModelProgress,
} from '../gpu/native-huggingface-runtime.ts';
import type { GpuWorkerClient } from '../gpu/gpu-worker-client.ts';
import type {
  PluginOllamaChatRequest,
  PluginOllamaCompletion,
  PluginOllamaContextPassage,
  PluginOllamaModel,
  PluginOllamaToolRoundCompletion,
  PluginOllamaToolRoundRequest,
} from '../ollama/types.ts';
import { GenerationLog, nativeDebug } from './generation-log.ts';
import { RETRIEVED_NOTES_LABEL } from './native-huggingface-chat-constants.ts';
import type { NativeChatModel } from '../gpu/native-chat-models-constants.ts';
import { asNativeMessages, selectedNativeTools } from './native-messages.ts';
import { CONTEXT_HEADER, PromptTrimmer } from './prompt-trimmer.ts';

import { nativePromptView } from './prompt-view.ts';
const GPU_FAILURE =
  /\b(?:webgpu|gpubuffer|buffer mapping|mapasync|failed to allocate memory|failed to call ortrun)\b/iu;

const GREETING_ONLY = /^(?:say\s+)?(?:hello|hi|hey)(?:\s+(?:there|everyone|all))?[.!?]*$/iu;

const LEADING_WHITESPACE = /^\s+/u;

export type NativeRagContext = {
  text: string;
  sources: readonly { uuid: string; label: string }[];
  /** The same context as separate passages, most relevant first, so the least relevant can be trimmed. */
  passages?: readonly PluginOllamaContextPassage[];
};

export type NativeHuggingFaceChatOptions = {
  worker: () => GpuWorkerClient;
  /** Recreates a worker after WebGPU reports a device/buffer failure. */
  resetWorker?: () => void;
  /** RAG is optional during the first empty-index chat, but never delegates elsewhere. */
  retrieve?: (query: string) => Promise<NativeRagContext>;
};

export type NativeHuggingFaceChatStatus = 'not-prepared' | 'preparing' | 'ready';

/** Every attempt is one tokenizer pass in the worker; trimming converges well before this. */
const MAX_FIT_ATTEMPTS = 48;

/** Removing at least this many characters per excess token keeps trimming from crawling. */
const TRIM_CHARS_PER_TOKEN = 2;

function abortError(): Error {
  const error = new Error('The request was aborted.');
  error.name = 'AbortError';
  return error;
}

function checkAbort(signal: AbortSignal): void {
  if (signal.aborted) throw abortError();
}

/** A failed WebGPU device keeps rejecting later ONNX calls; disposal is required. */
function isWebGpuFailure(error: unknown): boolean {
  return GPU_FAILURE.test(errorMessage(error, 'unknown error'));
}

async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  checkAbort(signal);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(abortError());
    signal.addEventListener('abort', abort, { once: true });
    void promise.finally(() => signal.removeEventListener('abort', abort)).then(resolve, reject);
  });
}

/** A greeting should validate chat without allocating the separate RAG model. */
function needsRag(text: string): boolean {
  return !GREETING_ONLY.test(text.trim());
}

function ragPassages(context: NativeRagContext): PluginOllamaContextPassage[] {
  if (context.passages && context.passages.length > 0) {
    return context.passages.map((passage) => ({ label: passage.label, text: passage.text }));
  }

  const text = context.text.trim();
  return text === ''
    ? []
    : [
        {
          label: RETRIEVED_NOTES_LABEL,
          text: text.startsWith(CONTEXT_HEADER) ? text.slice(CONTEXT_HEADER.length).trim() : text,
        },
      ];
}

/** Passes a turn's visible reply text to its listener; rounds are separated by a blank line. */
class ReplyStream {
  readonly #listener: (text: string) => void;
  #hasText = false;

  constructor(listener: (text: string) => void) {
    this.#listener = listener;
  }

  /** The text sink of one round; it drops the blanks a model starts with. */
  round(): (text: string) => void {
    let started = false;

    return (text) => {
      const delta = started ? text : text.replace(LEADING_WHITESPACE, '');
      if (delta === '') return;

      const separator = !started && this.#hasText ? '\n\n' : '';
      started = true;
      this.#hasText = true;
      this.#listener(separator + delta);
    };
  }
}

function latestQuestion(messages: readonly NativeChatMessage[]): string {
  return messages.filter((message) => message.role === 'user').at(-1)?.content ?? '';
}

/** One model call: the approved model, what it reads, and the turn's signal. */
type ModelCall = { model: string; prompt: NativeChatPrompt; signal: AbortSignal };

type GeneratedReply = {
  text: string;
  thinking?: string;
  toolCalls: PluginOllamaToolRoundCompletion['toolCalls'];
  doneReason?: 'length';
};

function asReply(generated: NativeChatGeneration): GeneratedReply {
  return {
    text: generated.text,
    ...(generated.thinking === undefined ? {} : { thinking: generated.thinking }),
    toolCalls: generated.toolCalls,
    ...(generated.truncated ? { doneReason: 'length' as const } : {}),
  };
}

/**
 * Browser-worker Hugging Face transport. It intentionally has no Ollama or
 * Bridge fallback: an approved local model either answers or exposes its own
 * failure. The old type names are kept only so the reviewed shared tool loop
 * can be reused unchanged.
 */
export class NativeHuggingFaceChat {
  readonly #options: NativeHuggingFaceChatOptions;
  readonly #retrieval = new WeakMap<AbortSignal, { question: string; passages: PluginOllamaContextPassage[] }>();
  readonly #capture = new WeakMap<AbortSignal, (view: PromptView) => void>();
  capture(signal: AbortSignal, receive: (view: PromptView) => void) {
    this.#capture.set(signal, receive);
  }
  readonly #streams = new Map<AbortSignal, ReplyStream>();
  readonly #images = new Map<AbortSignal, readonly NativeChatImage[]>();
  #prepared: Promise<void> | null = null;
  #preparedModel: string | null = null;
  #status: NativeHuggingFaceChatStatus = 'not-prepared';

  constructor(options: NativeHuggingFaceChatOptions) {
    if (!options || typeof options.worker !== 'function') {
      throw new Error('Native Hugging Face chat requires a GPU worker provider.');
    }

    this.#options = options;
  }

  models(): PluginOllamaModel[] {
    return NATIVE_CHAT_MODELS.map((model) => ({ id: model.id, label: model.label, efforts: ['off'] }));
  }

  status(model = NATIVE_CHAT_MODEL.id): NativeHuggingFaceChatStatus {
    return this.#preparedModel === model ? this.#status : 'not-prepared';
  }

  /**
   * Streams the visible reply text of every generation that runs with this
   * turn's signal (tool rounds are separated by a blank line, as in the final
   * text). Returns the unsubscribe function.
   */
  streamTo(signal: AbortSignal, listener: (text: string) => void): () => void {
    const stream = new ReplyStream(listener);
    this.#streams.set(signal, stream);

    return () => {
      if (this.#streams.get(signal) === stream) this.#streams.delete(signal);
    };
  }

  /**
   * Images the user attached to this turn's question. Every generation with
   * this signal sends them with the latest user message (Qwen3.5 only).
   * Returns the function that detaches them.
   */
  attachImages(signal: AbortSignal, images: readonly NativeChatImage[]): () => void {
    const attached = images.map((image) => ({ mediaType: image.mediaType, data: image.data }));
    this.#images.set(signal, attached);

    return () => {
      if (this.#images.get(signal) === attached) this.#images.delete(signal);
    };
  }

  /** Explicit Engine-control action. It never selects another backend. */
  async restart(model = NATIVE_CHAT_MODEL.id): Promise<void> {
    this.#assertModel(model);

    if (this.#status === 'preparing') {
      throw new Error('Wait for the native Qwen model download to finish before restarting it.');
    }

    if (this.#options.resetWorker) this.#options.resetWorker();
    else await this.#options.worker().releaseNativeChatModel();

    this.#forgetPreparedModel();
    await this.prepare(model);
  }

  /** Drops a model from the GPU, before its files are deleted. */
  async unload(model: string): Promise<void> {
    if (this.#preparedModel !== model) return;
    if (this.#status === 'preparing') throw new Error('Wait for this model to finish loading, then try again.');
    if (this.#options.resetWorker) this.#options.resetWorker();
    else await this.#options.worker().releaseNativeChatModel();

    this.#forgetPreparedModel();
  }

  /** Explicitly clears Qwen's own cached model assets, then fetches it again. */
  async reinstall(model = NATIVE_CHAT_MODEL.id, onProgress?: (progress: NativeModelProgress) => void): Promise<void> {
    this.#assertModel(model);

    if (this.#status === 'preparing') {
      throw new Error('Wait for the native Qwen model operation to finish before reinstalling it.');
    }

    this.#options.resetWorker?.();
    await this.#options.worker().reinstallNativeChatModel(model);
    this.#forgetPreparedModel();
    await this.prepare(model, onProgress);
  }

  /** Explicit settings/command action: download and prepare one approved model. */
  async prepare(model = NATIVE_CHAT_MODEL.id, onProgress?: (progress: NativeModelProgress) => void): Promise<void> {
    await this.#prepareModel(model, new AbortController().signal, onProgress);
  }

  async complete(request: PluginOllamaChatRequest): Promise<PluginOllamaCompletion> {
    const generated = await this.#generate(request, request.messages);
    return {
      text: generated.text,
      ...(generated.thinking === undefined ? {} : { thinking: generated.thinking }),
      ...(generated.doneReason === undefined ? {} : { doneReason: generated.doneReason }),
    };
  }

  async completeToolRound(request: PluginOllamaToolRoundRequest): Promise<PluginOllamaToolRoundCompletion> {
    const generated = await this.#generate(request, request.messages, request.tools);
    return {
      text: generated.text,
      ...(generated.thinking === undefined ? {} : { thinking: generated.thinking }),
      ...(generated.doneReason === undefined ? {} : { doneReason: generated.doneReason }),
      toolCalls: generated.toolCalls,
    };
  }

  #assertModel(id: string): NativeChatModel {
    const model = nativeChatModel(id);
    if (!model) throw new Error('The selected browser-local Hugging Face model is unavailable.');

    return model;
  }

  async #prepareModel(
    model: string,
    signal: AbortSignal,
    onProgress?: (progress: NativeModelProgress) => void,
  ): Promise<void> {
    this.#assertModel(model);

    if (!this.#prepared || this.#preparedModel !== model) {
      this.#status = 'preparing';
      this.#preparedModel = model;
      this.#prepared = this.#options.worker().prepareNativeChatModel(model, onProgress);
    }

    try {
      await abortable(this.#prepared, signal);
      this.#status = 'ready';
    } catch (error) {
      if (!(error instanceof Error && error.name === 'AbortError')) {
        this.#forgetPreparedModel();

        if (isWebGpuFailure(error)) {
          this.#options.resetWorker?.();
          nativeDebug('gpu:worker-reset', { stage: 'prepare', error: errorMessage(error, 'unknown error') });
        }
      }

      throw error;
    }
  }

  /**
   * Fits the request into the model's real prompt limit, counted by the
   * worker with the model's own chat template and tools. Context passages go
   * first (least relevant first), then the oldest history, then the longest
   * current-turn tool result is shortened. The system prompt and the current
   * question are never cut.
   */
  async #fitToPromptLimit(
    { model, prompt, signal }: ModelCall,
    passages: readonly PluginOllamaContextPassage[],
  ): Promise<NativeChatPrompt> {
    const trimmer = new PromptTrimmer(prompt.messages, passages);

    for (let attempt = 0; attempt < MAX_FIT_ATTEMPTS; attempt += 1) {
      checkAbort(signal);
      const candidate = { ...prompt, messages: trimmer.messages() };
      const tokens = await this.#options.worker().countChatTokens(model, candidate);

      if (tokens <= NATIVE_CHAT_MAX_PROMPT_TOKENS) {
        if (attempt > 0) nativeDebug('prompt:fitted', { tokens, ...trimmer.summary() });

        return candidate;
      }

      if (!trimmer.trim((tokens - NATIVE_CHAT_MAX_PROMPT_TOKENS) * TRIM_CHARS_PER_TOKEN)) {
        throw new Error(
          `This request needs ${tokens} tokens, but browser-local models accept at most ${NATIVE_CHAT_MAX_PROMPT_TOKENS}. Ask a shorter question or start a new chat.`,
        );
      }
    }

    throw new Error(
      'The request could not be fitted into the browser-local model. Ask a shorter question or start a new chat.',
    );
  }

  /** The images attached to this turn, refused for a model that reads text only. */
  #imagesFor(model: NativeChatModel, signal: AbortSignal): readonly NativeChatImage[] | undefined {
    const images = this.#images.get(signal) ?? [];
    if (images.length === 0) return undefined;

    if (!model.images) {
      throw new Error(`${model.label} reads text only. Choose Qwen3.5 0.8B or Qwen3.5 2B to ask about an image.`);
    }

    return images;
  }

  /** The given passages plus what note search finds for this question. */
  async #passagesFor(
    question: string,
    request: Pick<PluginOllamaChatRequest, 'signal' | 'passages'>,
  ): Promise<PluginOllamaContextPassage[]> {
    const given = [...(request.passages ?? [])];

    if (question === '' || !this.#options.retrieve || !needsRag(question)) {
      nativeDebug('rag:skipped', { reason: 'greeting-or-no-index-request' });
      return given;
    }

    const prior = this.#retrieval.get(request.signal);
    if (prior?.question === question) return [...given, ...prior.passages];

    nativeDebug('rag:start', { queryChars: question.length });
    const context = await abortable(this.#options.retrieve(question), request.signal);
    nativeDebug('rag:complete', { contextChars: context.text.length, sources: context.sources.length });
    const passages = ragPassages(context);
    this.#retrieval.set(request.signal, { question, passages });
    return [...given, ...passages];
  }

  async #runModel({ model, prompt, signal }: ModelCall, startedAt: number): Promise<GeneratedReply> {
    nativeDebug('generation:request', { elapsedMs: Date.now() - startedAt, messages: prompt.messages.length });
    const stream = this.#streams.get(signal);
    const log = new GenerationLog(startedAt);

    try {
      const generated = await abortable(
        this.#options.worker().generateChat(model, prompt, {
          signal,
          onProgress: (progress) => log.progress(progress),
          ...(stream === undefined ? {} : { onText: stream.round() }),
        }),
        signal,
      );
      log.complete(generated);
      return asReply(generated);
    } finally {
      log.stop();
    }
  }

  async preview(request: PluginOllamaToolRoundRequest): Promise<PromptView> {
    const model = this.#assertModel(request.model);
    const messages = asNativeMessages(request.messages);
    const question = latestQuestion(messages);
    const tools = model.tools ? selectedNativeTools(question, request.tools) : undefined;
    const prompt = { messages, tools, images: this.#imagesFor(model, request.signal) };
    const passages = await this.#passagesFor(question, request);

    if (this.status(request.model) !== 'ready') {
      const view = nativePromptView(request.model, {
        ...prompt,
        messages: new PromptTrimmer(messages, passages).messages(),
      });
      view.warnings.push('Model unloaded. The tokenizer may trim history and retrieved text when you send.');
      return view;
    }

    return nativePromptView(
      request.model,
      await this.#fitToPromptLimit({ model: request.model, prompt, signal: request.signal }, passages),
    );
  }

  async #generate(
    request: Pick<PluginOllamaChatRequest, 'model' | 'signal' | 'passages'>,
    messages: readonly PluginOllamaToolRoundRequest['messages'][number][],
    tools?: readonly PluginOllamaToolRoundRequest['tools'][number][],
  ): Promise<GeneratedReply> {
    const model = this.#assertModel(request.model);
    checkAbort(request.signal);
    const startedAt = Date.now();
    const nativeMessages = asNativeMessages(messages);
    const question = latestQuestion(nativeMessages);
    // A model whose tool calls can't be read back is offered no tools at all.
    const nativeTools = model.tools ? selectedNativeTools(question, tools) : undefined;
    nativeDebug('turn:start', {
      messages: nativeMessages.length,
      userChars: question.length,
      offeredTools: tools?.length ?? 0,
      attachedTools: nativeTools?.length ?? 0,
      model: request.model,
      thinking: 'off',
    });
    const images = this.#imagesFor(model, request.signal);
    const call: ModelCall = {
      model: request.model,
      prompt: { messages: nativeMessages, tools: nativeTools, images },
      signal: request.signal,
    };

    try {
      const passages = await this.#passagesFor(question, request);
      await this.#prepareModel(call.model, call.signal);
      const prompt = await this.#fitToPromptLimit(call, passages);
      this.#capture.get(call.signal)?.(nativePromptView(call.model, prompt));
      this.#capture.delete(call.signal);
      return await this.#runModel({ ...call, prompt }, startedAt);
    } catch (error) {
      throw this.#generationFailure(error, startedAt);
    }
  }

  /** The error to report. A failed WebGPU device also needs a new worker. */
  #generationFailure(error: unknown, startedAt: number): unknown {
    const detail = errorMessage(error, 'unknown error');
    const elapsedMs = Date.now() - startedAt;

    if (!isWebGpuFailure(error)) {
      nativeDebug('turn:failed', { elapsedMs, error: detail });
      return error;
    }

    this.#forgetPreparedModel();
    this.#options.resetWorker?.();
    nativeDebug('gpu:worker-reset', { stage: 'generation', elapsedMs, error: detail });
    return new Error('WebGPU ran out of memory. The native worker was reset; retry the request now.', {
      cause: error,
    });
  }

  #forgetPreparedModel(): void {
    this.#prepared = null;
    this.#preparedModel = null;
    this.#status = 'not-prepared';
  }
}
