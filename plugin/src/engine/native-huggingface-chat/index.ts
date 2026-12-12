import { nativeChatModel, NATIVE_CHAT_MAX_PROMPT_TOKENS, NATIVE_CHAT_MODEL, NATIVE_CHAT_MODELS } from '../gpu/native-huggingface-runtime.ts';
import type { NativeChatImage, NativeChatMessage, NativeModelProgress, NativeToolDefinition } from '../gpu/native-huggingface-runtime.ts';
import type { GpuWorkerClient } from '../gpu/gpu-worker-client.ts';
import type { PluginOllamaChatRequest, PluginOllamaCompletion, PluginOllamaContextPassage, PluginOllamaModel, PluginOllamaToolRoundCompletion, PluginOllamaToolRoundRequest } from '../ollama/types.ts';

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

const CONTEXT_HEADER = 'Retrieved Logseq context (answer from this only when relevant):';
const SHORTENED_MARKER = '\n[shortened to fit the browser-local model]';
/** A tool result is never cut below this; past it, the request is reported as too long. */
const MIN_TOOL_RESULT_CHARS = 400;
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

function nativeDebug(stage: string, fields: Record<string, unknown> = {}): void {
  console.info('[Logseq AI][native]', stage, fields);
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message.trim() !== '' ? error.message.trim() : 'unknown error';
}

/** A failed WebGPU device keeps rejecting later ONNX calls; disposal is required. */
function isWebGpuFailure(error: unknown): boolean {
  return /\b(?:webgpu|gpubuffer|buffer mapping|mapasync|failed to allocate memory|failed to call ortrun)\b/iu.test(errorMessage(error));
}

async function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  checkAbort(signal);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(abortError());
    signal.addEventListener('abort', abort, { once: true });
    void promise.then(
      (value) => {
        signal.removeEventListener('abort', abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', abort);
        reject(error);
      },
    );
  });
}

function asNativeMessages(messages: readonly PluginOllamaToolRoundRequest['messages'][number][]): NativeChatMessage[] {
  return messages.map((message) => {
    if (message.role === 'tool') return { role: 'tool', content: message.content, toolName: message.toolName };
    return {
      role: message.role,
      content: message.content,
      ...('toolCalls' in message && message.toolCalls !== undefined ? { toolCalls: message.toolCalls.map((call) => ({ function: { name: call.function.name, arguments: { ...call.function.arguments } } })) } : {}),
    };
  });
}

function asNativeTools(tools: readonly PluginOllamaToolRoundRequest['tools'][number][]): NativeToolDefinition[] {
  return tools.map((tool) => ({ type: 'function', function: { name: tool.function.name, description: tool.function.description, parameters: { ...tool.function.parameters } } }));
}

/** A greeting should validate chat without allocating the separate RAG model. */
function needsRag(text: string): boolean {
  return !/^(?:say\s+)?(?:hello|hi|hey)(?:\s+(?:there|everyone|all))?[.!?]*$/iu.test(text.trim());
}

/**
 * What a message asks for, by word stems in English and Ukrainian. Stems, not
 * whole words, so "tags", "tagged", "теги", "тегів" or "властивості" count.
 * JavaScript's \b is ASCII-only, so a Cyrillic stem only needs no letter before it.
 */
const INTENT_WORDS = {
  graph: /\b(?:notes?|graph|pages?|blocks?|journals?|logseq|find|search|read|show|list|outline|look\s+up)\b|(?<!\p{L})(?:нотат|запис|сторін|блок|журнал|щоденник|знайд|знайт|пошук|шука|покаж|прочит|переглян|список|граф)/iu,
  append: /\b(?:append|add(?:s|ed|ing)?|insert)\b|(?<!\p{L})(?:дода|допиш|встав)/iu,
  update: /\b(?:update|edit|rewrite|change|fix|replace)\w*\b|(?<!\p{L})(?:зміни|змін|редаг|онов|виправ|перепиш|замін)/iu,
  create: /\bcreat\w*\b|\bnew\s+page\b|(?<!\p{L})(?:створ|нов(?:а|у)\s+сторін)/iu,
  rename: /\brenam\w*\b|(?<!\p{L})переймену/iu,
  remove: /\b(?:delete|remove|erase)\w*\b|(?<!\p{L})(?:видал|вилуч|прибер|стер)/iu,
  move: /\bmov(?:e|es|ed|ing)\b|(?<!\p{L})(?:перемісти|перенес|пересун)/iu,
  metadata: /\b(?:tag\w*|propert(?:y|ies)|status|priority|deadline|scheduled|label\w*)\b|(?:^|\s)#[^\s#]|(?<!\p{L})(?:тег|мітк|теґ|властивост|статус|пріоритет|дедлайн|термін)/iu,
} as const;

/**
 * Qwen's chat template serializes every offered schema into the prompt, and
 * the whole prompt has 1,536 tokens (NATIVE_CHAT_MAX_PROMPT_TOKENS). Offer
 * only the small, relevant subset; tool execution still independently
 * validates every requested call.
 */
function selectedNativeTools(
  text: string,
  tools: readonly PluginOllamaToolRoundRequest['tools'][number][] | undefined,
): NativeToolDefinition[] | undefined {
  if (!tools || tools.length === 0) return undefined;
  const wants = (intent: keyof typeof INTENT_WORDS): boolean => INTENT_WORDS[intent].test(text);
  const names = new Set<string>();
  if (wants('graph')) {
    names.add('search_pages');
    names.add('get_page');
  }
  if (wants('append')) names.add('append_blocks');
  if (wants('update')) names.add('update_block');
  if (wants('create')) names.add('create_page');
  if (wants('rename')) names.add('rename_page');
  if (wants('remove')) {
    names.add('remove_blocks');
    names.add('remove_pages');
  }
  if (wants('move')) names.add('move_blocks');
  if (wants('metadata')) {
    names.add('update_tags_and_properties');
    // Pages are found by title. "Add a tag" is a metadata change, not new text, unless the
    // message asks for something new (append_blocks costs ~320 of the 1,536 tokens).
    names.add('search_pages');
    if (!/\bnew\b|(?<!\p{L})нов/iu.test(text)) names.delete('append_blocks');
  }
  if (names.size === 0) return undefined;
  // Block-targeted writes need a reviewed read first to obtain a block handle.
  if ([...names].some((name) => /^(?:append_blocks|update_block|remove_blocks|move_blocks|update_tags_and_properties)$/u.test(name))) {
    names.add('get_page');
  }
  return asNativeTools(tools.filter((tool) => names.has(tool.function.name)));
}

function withPassages(content: string, passages: readonly PluginOllamaContextPassage[]): string {
  if (passages.length === 0) return content;
  return `${CONTEXT_HEADER}\n${passages.map((passage) => `[${passage.label}]\n${passage.text}`).join('\n\n')}\n\nUser question:\n${content}`;
}

function ragPassages(context: NativeRagContext): PluginOllamaContextPassage[] {
  if (context.passages && context.passages.length > 0) return context.passages.map((passage) => ({ label: passage.label, text: passage.text }));
  const text = context.text.trim();
  return text === '' ? [] : [{ label: 'Retrieved notes', text: text.startsWith(CONTEXT_HEADER) ? text.slice(CONTEXT_HEADER.length).trim() : text }];
}

type Stream = { listener: (text: string) => void; streamed: boolean };

/**
 * Browser-worker Hugging Face transport. It intentionally has no Ollama or
 * Bridge fallback: an approved local model either answers or exposes its own
 * failure. The old type names are kept only so the reviewed shared tool loop
 * can be reused unchanged.
 */
export class NativeHuggingFaceChat {
  readonly #options: NativeHuggingFaceChatOptions;
  readonly #streams = new Map<AbortSignal, Stream>();
  readonly #images = new Map<AbortSignal, readonly NativeChatImage[]>();
  #prepared: Promise<void> | null = null;
  #preparedModel: string | null = null;
  #status: NativeHuggingFaceChatStatus = 'not-prepared';

  constructor(options: NativeHuggingFaceChatOptions) {
    if (!options || typeof options.worker !== 'function') throw new Error('Native Hugging Face chat requires a GPU worker provider.');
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
    const stream: Stream = { listener, streamed: false };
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
    if (this.#status === 'preparing') throw new Error('Wait for the native Qwen model download to finish before restarting it.');
    if (this.#options.resetWorker) this.#options.resetWorker();
    else await this.#options.worker().releaseNativeChatModel();
    this.#prepared = null;
    this.#preparedModel = null;
    this.#status = 'not-prepared';
    await this.prepare(model);
  }

  /** Drops a model from the GPU, before its files are deleted. */
  async unload(model: string): Promise<void> {
    if (this.#preparedModel !== model) return;
    if (this.#status === 'preparing') throw new Error('Wait for this model to finish loading, then try again.');
    if (this.#options.resetWorker) this.#options.resetWorker();
    else await this.#options.worker().releaseNativeChatModel();
    this.#prepared = null;
    this.#preparedModel = null;
    this.#status = 'not-prepared';
  }

  /** Explicitly clears Qwen's own cached model assets, then fetches it again. */
  async reinstall(model = NATIVE_CHAT_MODEL.id, onProgress?: (progress: NativeModelProgress) => void): Promise<void> {
    this.#assertModel(model);
    if (this.#status === 'preparing') throw new Error('Wait for the native Qwen model operation to finish before reinstalling it.');
    this.#options.resetWorker?.();
    await this.#options.worker().reinstallNativeChatModel(model);
    this.#prepared = null;
    this.#preparedModel = null;
    this.#status = 'not-prepared';
    await this.prepare(model, onProgress);
  }

  /** Explicit settings/command action: download and prepare one approved model. */
  async prepare(model = NATIVE_CHAT_MODEL.id, onProgress?: (progress: NativeModelProgress) => void): Promise<void> {
    await this.#prepare(model, new AbortController().signal, onProgress);
  }

  async complete(request: PluginOllamaChatRequest): Promise<PluginOllamaCompletion> {
    const generated = await this.#generate(request, request.messages);
    return { text: generated.text, ...(generated.thinking === undefined ? {} : { thinking: generated.thinking }), ...(generated.doneReason === undefined ? {} : { doneReason: generated.doneReason }) };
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

  #assertModel(model: string): void {
    if (!nativeChatModel(model)) throw new Error('The selected browser-local Hugging Face model is unavailable.');
  }

  async #prepare(model: string, signal: AbortSignal, onProgress?: (progress: NativeModelProgress) => void): Promise<void> {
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
        this.#prepared = null;
        this.#preparedModel = null;
        this.#status = 'not-prepared';
        if (isWebGpuFailure(error)) {
          this.#options.resetWorker?.();
          nativeDebug('gpu:worker-reset', { stage: 'prepare', error: errorMessage(error) });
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
  async #fit(model: string, messages: readonly NativeChatMessage[], passages: readonly PluginOllamaContextPassage[], tools: readonly NativeToolDefinition[] | undefined, signal: AbortSignal, images: readonly NativeChatImage[] = []): Promise<NativeChatMessage[]> {
    let latestUser = -1;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]!.role === 'user') {
        latestUser = index;
        break;
      }
    }
    const firstHistory = messages[0]?.role === 'system' ? 1 : 0;
    let keptPassages = latestUser === -1 ? 0 : passages.length;
    let dropped = 0;
    const shortened = new Map<number, number>();
    const assemble = (): NativeChatMessage[] => {
      const output: NativeChatMessage[] = [];
      messages.forEach((message, index) => {
        if (index >= firstHistory && index < firstHistory + dropped) return;
        if (index === latestUser) output.push({ ...message, content: withPassages(message.content, passages.slice(0, keptPassages)) });
        else if (shortened.has(index)) output.push({ ...message, content: message.content.slice(0, shortened.get(index)) + SHORTENED_MARKER });
        else output.push(message);
      });
      return output;
    };
    for (let attempt = 0; attempt < MAX_FIT_ATTEMPTS; attempt += 1) {
      checkAbort(signal);
      const candidate = assemble();
      const tokens = await this.#options.worker().countChatTokens(model, candidate, tools, images.length > 0 ? images : undefined);
      if (tokens <= NATIVE_CHAT_MAX_PROMPT_TOKENS) {
        if (attempt > 0) nativeDebug('prompt:fitted', { tokens, passages: keptPassages, droppedHistory: dropped, shortenedToolResults: shortened.size });
        return candidate;
      }
      const excessChars = (tokens - NATIVE_CHAT_MAX_PROMPT_TOKENS) * TRIM_CHARS_PER_TOKEN;
      if (keptPassages > 0) {
        keptPassages -= 1;
        continue;
      }
      if (latestUser > firstHistory + dropped) {
        let removed = 0;
        while (latestUser > firstHistory + dropped && removed < excessChars) {
          removed += messages[firstHistory + dropped]!.content.length + 16;
          dropped += 1;
        }
        // Keep the remaining history user-led, as every chat template expects.
        while (latestUser > firstHistory + dropped && messages[firstHistory + dropped]!.role !== 'user') dropped += 1;
        continue;
      }
      let target = -1;
      let targetLength = 0;
      for (let index = latestUser + 1; index < messages.length; index += 1) {
        if (messages[index]!.role !== 'tool') continue;
        const length = shortened.get(index) ?? messages[index]!.content.length;
        if (length > targetLength) {
          target = index;
          targetLength = length;
        }
      }
      if (target !== -1 && targetLength > MIN_TOOL_RESULT_CHARS) {
        shortened.set(target, Math.max(MIN_TOOL_RESULT_CHARS, targetLength - Math.max(excessChars, Math.ceil(targetLength / 4))));
        continue;
      }
      throw new Error(`This request needs ${tokens} tokens, but browser-local models accept at most ${NATIVE_CHAT_MAX_PROMPT_TOKENS}. Ask a shorter question or start a new chat.`);
    }
    throw new Error('The request could not be fitted into the browser-local model. Ask a shorter question or start a new chat.');
  }

  async #generate(
    request: Pick<PluginOllamaChatRequest, 'model' | 'signal' | 'passages'>,
    messages: readonly PluginOllamaToolRoundRequest['messages'][number][],
    tools?: readonly PluginOllamaToolRoundRequest['tools'][number][],
  ): Promise<{ text: string; thinking?: string; toolCalls: PluginOllamaToolRoundCompletion['toolCalls']; doneReason?: 'length' }> {
    this.#assertModel(request.model);
    checkAbort(request.signal);
    const startedAt = Date.now();
    const model = nativeChatModel(request.model)!;
    const nativeMessages = asNativeMessages(messages);
    const latestUser = [...nativeMessages].reverse().find((message) => message.role === 'user');
    // A model whose tool calls can't be read back is offered no tools at all.
    const nativeTools = model.tools ? selectedNativeTools(latestUser?.content ?? '', tools) : undefined;
    nativeDebug('turn:start', {
      messages: nativeMessages.length,
      userChars: latestUser?.content.length ?? 0,
      offeredTools: tools?.length ?? 0,
      attachedTools: nativeTools?.length ?? 0,
      model: request.model,
      thinking: 'off',
    });
    const images = this.#images.get(request.signal) ?? [];
    if (images.length > 0 && !model.images) throw new Error(`${model.label} reads text only. Choose Qwen3.5 0.8B or Qwen3.5 2B to ask about an image.`);
    try {
      const passages: PluginOllamaContextPassage[] = [...(request.passages ?? [])];
      if (latestUser && this.#options.retrieve && needsRag(latestUser.content)) {
        nativeDebug('rag:start', { queryChars: latestUser.content.length });
        const context = await abortable(this.#options.retrieve(latestUser.content), request.signal);
        nativeDebug('rag:complete', { contextChars: context.text.length, sources: context.sources.length });
        passages.push(...ragPassages(context));
      } else {
        nativeDebug('rag:skipped', { reason: 'greeting-or-no-index-request' });
      }
      await this.#prepare(request.model, request.signal);
      const fitted = await this.#fit(request.model, nativeMessages, passages, nativeTools, request.signal, images);
      nativeDebug('generation:request', { elapsedMs: Date.now() - startedAt, messages: fitted.length });
      const stream = this.#streams.get(request.signal);
      let started = false;
      const onText = stream
        ? (text: string): void => {
          let delta = text;
          if (!started) {
            delta = delta.replace(/^\s+/u, '');
            if (delta === '') return;
            started = true;
            if (stream.streamed) delta = '\n\n' + delta;
          }
          stream.streamed = true;
          stream.listener(delta);
        }
        : undefined;
      let tokens = 0;
      let lastProgress = '';
      const heartbeat = setInterval(() => nativeDebug('generation:waiting', { elapsedMs: Date.now() - startedAt, tokens }), 5_000);
      try {
        const generated = await abortable(this.#options.worker().generateChat(request.model, fitted, nativeTools, (progress) => {
          tokens = progress.tokens ?? tokens;
          if (progress.status === lastProgress && progress.status !== 'generation:token') return;
          lastProgress = progress.status;
          if (progress.status.startsWith('generation:')) nativeDebug(progress.status, { tokens, elapsedMs: progress.elapsedMs ?? Date.now() - startedAt, ...(progress.detail === undefined ? {} : { detail: progress.detail }) });
        }, { signal: request.signal, ...(onText === undefined ? {} : { onText }), ...(images.length === 0 ? {} : { images }) }), request.signal);
        nativeDebug('generation:complete', { elapsedMs: Date.now() - startedAt, tokens, textChars: generated.text.length, toolCalls: generated.toolCalls.length, truncated: generated.truncated === true });
        return {
          text: generated.text,
          ...(generated.thinking === undefined ? {} : { thinking: generated.thinking }),
          toolCalls: generated.toolCalls,
          ...(generated.truncated ? { doneReason: 'length' as const } : {}),
        };
      } finally {
        clearInterval(heartbeat);
      }
    } catch (error) {
      const detail = errorMessage(error);
      if (isWebGpuFailure(error)) {
        this.#prepared = null;
        this.#preparedModel = null;
        this.#status = 'not-prepared';
        this.#options.resetWorker?.();
        nativeDebug('gpu:worker-reset', { stage: 'generation', elapsedMs: Date.now() - startedAt, error: detail });
        throw new Error('WebGPU ran out of memory. The native worker was reset; retry the request now.');
      }
      nativeDebug('turn:failed', { elapsedMs: Date.now() - startedAt, error: detail });
      throw error;
    }
  }
}
