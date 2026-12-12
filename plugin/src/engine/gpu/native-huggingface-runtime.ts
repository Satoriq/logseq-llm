import { NativeVisibleTextFilter, parseNativeAssistantText } from './native-chat-text.ts';
import { NATIVE_MODEL_VERIFICATION_CACHE, verifyCachedModelFiles, verifyingModelFetch } from './native-model-fetch.ts';
import { nativeModelManifest } from './native-model-manifests.ts';

/**
 * Browser-local models are deliberately curated rather than accepting an
 * arbitrary Hub id.  Each entry is an official ONNX Community export which
 * Transformers.js can run with WebGPU, and is pinned to a reviewed revision.
 * Raw Hugging Face/PyTorch repositories cannot run in this browser runtime.
 */
export const NATIVE_RAG_EMBEDDING_MODEL = {
  id: 'onnx-community/Qwen3-Embedding-0.6B-ONNX',
  revision: '36a6d64',
  dtype: 'q4f16',
} as const;

export type NativeChatModel = {
  id: string;
  label: string;
  revision: string;
  /** Qwen3.5 needs its dedicated multimodal loader; the rest use text-generation. */
  loader: 'qwen3_5' | 'text-generation';
  dtype: 'q4f16';
  /**
   * False when the model's tool-call format can't be read back from decoded
   * text (LFM2 marks calls with special tokens that decoding strips), so it is
   * offered no tools and stays a plain chat model.
   */
  tools: boolean;
  /** True for Qwen3.5: its vision encoder reads attached images. */
  images: boolean;
  /** What it is good for, shown in the install list. */
  note: string;
};

export const NATIVE_CHAT_MODELS: readonly NativeChatModel[] = [
  {
    id: 'onnx-community/Qwen3.5-0.8B-ONNX',
    label: 'Qwen3.5 0.8B',
    revision: '8fe9dbe',
    loader: 'qwen3_5',
    dtype: 'q4f16',
    tools: true,
    images: true,
    note: 'the default; reads notes and images',
  },
  {
    id: 'onnx-community/Qwen3-0.6B-ONNX',
    label: 'Qwen3 0.6B · Fast',
    revision: '79346d370dfae34801d26993fda9ae2372900fd0',
    loader: 'text-generation',
    dtype: 'q4f16',
    tools: true,
    images: false,
    note: 'fastest; text only',
  },
  {
    id: 'onnx-community/Qwen2.5-Coder-0.5B-Instruct',
    label: 'Qwen2.5 Coder 0.5B',
    revision: '604bb1988ff789d5024d589c63cf9ae81c0c8ab5',
    loader: 'text-generation',
    dtype: 'q4f16',
    tools: true,
    images: false,
    note: 'for code; text only',
  },
  {
    id: 'onnx-community/LFM2-1.2B-ONNX',
    label: 'LFM2 1.2B',
    revision: 'dd095948cf23919ef2fcb635a156ce59975f35ff',
    loader: 'text-generation',
    dtype: 'q4f16',
    tools: false,
    images: false,
    note: 'plain chat; cannot open your notes itself',
  },
  {
    id: 'onnx-community/Qwen3.5-2B-ONNX',
    label: 'Qwen3.5 2B · Larger',
    revision: '315216e893038beefcc6eba41ac168913dd0d879',
    loader: 'qwen3_5',
    dtype: 'q4f16',
    tools: true,
    images: true,
    note: 'better answers, slower; reads notes and images',
  },
] as const;

/** The small general-purpose default, kept for @ai and first-run chat. */
export const NATIVE_CHAT_MODEL = NATIVE_CHAT_MODELS[0]!;

export function nativeChatModel(id: string): NativeChatModel | undefined {
  return NATIVE_CHAT_MODELS.find((model) => model.id === id);
}

export const NATIVE_HUGGINGFACE_MODEL_IDS = [NATIVE_RAG_EMBEDDING_MODEL.id, ...NATIVE_CHAT_MODELS.map((model) => model.id)] as const;
/** Transformers.js's browser Cache Storage bucket, explicitly pinned so the
 * reinstall action removes only assets the native plugin owns. */
export const NATIVE_TRANSFORMERS_CACHE_KEY = 'transformers-cache';
/** Above this, ONNX Runtime's WebGPU KV/cache allocations are unreliable in Logseq's renderer. */
export const NATIVE_CHAT_MAX_PROMPT_TOKENS = 1_536;
/**
 * New tokens per reply. Decoding grows the KV cache one token at a time, so
 * this is far cheaper than a longer prompt; Stop interrupts it at any point.
 */
export const NATIVE_CHAT_MAX_NEW_TOKENS = 512;

/** One user-attached image for the current question (base64 bytes). */
export type NativeChatImage = { mediaType: string; data: string };
export const NATIVE_CHAT_MAX_IMAGES = 2;
export const NATIVE_CHAT_IMAGE_MEDIA_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
/** Base64 characters per image (about 9 MB of image data). */
export const NATIVE_CHAT_MAX_IMAGE_CHARS = 12_000_000;
/**
 * Longest image side sent to the vision encoder. Qwen merges 2x2 patches, so
 * 448 px costs at most about 200-256 prompt tokens, leaving room in the
 * 1,536-token prompt for the question and some note context.
 */
export const NATIVE_IMAGE_MAX_SIDE = 448;

export type NativeChatMessage = { role: 'system' | 'user' | 'assistant' | 'tool'; content: string; toolCalls?: NativeToolCall[]; toolName?: string };
export type NativeToolDefinition = { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } };
export type NativeToolCall = { function: { name: string; arguments: Record<string, unknown> } };
export type NativeChatGeneration = {
  text: string;
  thinking?: string;
  toolCalls: NativeToolCall[];
  /** The reply stopped at NATIVE_CHAT_MAX_NEW_TOKENS rather than finishing. */
  truncated?: boolean;
  /** Stop interrupted the generation; the text is what was produced so far. */
  interrupted?: boolean;
};
export type NativeModelProgress = { status: string; file?: string; loaded?: number; total?: number; progress?: number; tokens?: number; elapsedMs?: number; detail?: string };
export type NativeGenerateOptions = {
  onProgress?: (progress: NativeModelProgress) => void;
  /** Visible reply text as it is generated; tool-call and reasoning markup never appear. */
  onText?: (text: string) => void;
  /** Receives this generation's interrupt handle as soon as it starts. */
  onInterruptible?: (interrupt: () => void) => void;
  maxNewTokens?: number;
  /** Qwen3.5 only: images attached to the current question. */
  images?: readonly NativeChatImage[];
};

type TensorLike = { tolist(): unknown[]; dispose?: () => void };
type EmbeddingPipeline = {
  (texts: string | string[], options: { pooling: 'last_token'; normalize: true }): Promise<TensorLike>;
  dispose?: () => void;
};
type ChatTemplateOptions = { add_generation_prompt: true; enable_thinking?: false; tools?: unknown[]; tokenize?: false };
type TokenizedPrompt = { input_ids?: { dims?: unknown } };
type ChatProcessor = {
  apply_chat_template(messages: unknown[], options: ChatTemplateOptions): string;
  (prompt: string, images?: unknown[]): Promise<TokenizedPrompt>;
  batch_decode(tokens: unknown, options: { skip_special_tokens: true }): string[];
  tokenizer?: ChatTokenizer;
};
type ChatTokenizer = {
  all_special_ids: readonly number[];
  decode(tokens: unknown, options: { skip_special_tokens: true }): string;
  apply_chat_template?(messages: unknown[], options: ChatTemplateOptions): string;
  (prompt: string, options?: { add_special_tokens?: boolean }): Promise<TokenizedPrompt> | TokenizedPrompt;
};
type ChatTensor = { slice(...slices: unknown[]): unknown };
type StoppingCriteria = { interrupt(): void };
type ChatModel = {
  generate(options: Record<string, unknown>): Promise<ChatTensor>;
  dispose?: () => void;
};
type TextGenerationPipeline = {
  tokenizer?: ChatTokenizer;
  (prompt: string, options: { max_new_tokens: number; do_sample: false; return_full_text: false; add_special_tokens: false; streamer?: unknown; stopping_criteria?: StoppingCriteria }): Promise<unknown>;
  dispose?: () => void;
};

type TransformersRuntime = {
  env: {
    allowRemoteModels: boolean;
    allowLocalModels: boolean;
    useFS: boolean;
    useBrowserCache: boolean;
    useFSCache: boolean;
    useWasmCache: boolean;
    cacheKey: string;
    experimental_useCrossOriginStorage: boolean;
    fetch?: (input: string | URL, init?: unknown) => Promise<unknown>;
    logLevel?: number;
    backends: { onnx: { wasm?: { wasmPaths?: { wasm: string; mjs: string }; numThreads?: number; proxy?: boolean } } };
  };
  pipeline(task: 'feature-extraction', model: string, options: { revision: string; device: 'webgpu'; dtype: string; progress_callback?: (progress: NativeModelProgress) => void }): Promise<EmbeddingPipeline>;
  pipeline(task: 'text-generation', model: string, options: { revision: string; device: 'webgpu'; dtype: string; progress_callback?: (progress: NativeModelProgress) => void }): Promise<TextGenerationPipeline>;
  AutoProcessor: { from_pretrained(model: string, options: { revision: string; progress_callback?: (progress: NativeModelProgress) => void }): Promise<ChatProcessor> };
  AutoTokenizer: { from_pretrained(model: string, options: { revision: string; progress_callback?: (progress: NativeModelProgress) => void }): Promise<ChatTokenizer> };
  Qwen3_5ForConditionalGeneration: {
    from_pretrained(model: string, options: { revision: string; device: 'webgpu'; dtype: { embed_tokens: 'q4'; vision_encoder: 'fp16'; decoder_model_merged: 'q4' }; progress_callback?: (progress: NativeModelProgress) => void }): Promise<ChatModel>;
  };
  TextStreamer: new (tokenizer: ChatTokenizer, options: { skip_prompt: true; skip_special_tokens: true; callback_function: (text: string) => void; token_callback_function: (tokens: unknown) => void }) => unknown;
  InterruptableStoppingCriteria: new () => StoppingCriteria;
  RawImage: { fromBlob(blob: Blob): Promise<RawImageLike> };
};

type RawImageLike = { width: number; height: number; resize(width: number, height: number): Promise<RawImageLike> };

function nativeError(message: string): Error {
  return new Error('Native Hugging Face runtime: ' + message);
}

function configure(runtime: TransformersRuntime, wasmPaths: { wasm: string; mjs: string }): void {
  runtime.env.allowRemoteModels = true;
  runtime.env.allowLocalModels = false;
  runtime.env.useFS = false;
  runtime.env.useBrowserCache = true;
  runtime.env.useFSCache = false;
  runtime.env.useWasmCache = true;
  runtime.env.cacheKey = NATIVE_TRANSFORMERS_CACHE_KEY;
  runtime.env.experimental_useCrossOriginStorage = false;
  runtime.env.logLevel = 40;
  // Only manifest-listed files at the pinned revision are fetched, and every
  // byte is checked against the pinned size and SHA-256 before it is cached.
  runtime.env.fetch = verifyingModelFetch((url, init) => globalThis.fetch(url, init), undefined, async (url) => {
    if (!('caches' in globalThis)) return undefined;
    return (await globalThis.caches.open(NATIVE_TRANSFORMERS_CACHE_KEY)).match(url);
  });
  const wasm = runtime.env.backends.onnx.wasm ?? (runtime.env.backends.onnx.wasm = {});
  wasm.wasmPaths = wasmPaths;
  wasm.numThreads = 1;
  wasm.proxy = false;
}

/** Models whose already-cached files were checked against their manifest in this worker. */
const cacheVerifiedModels = new Set<string>();

/**
 * Files cached before verification existed were never checked. Hash each one
 * once against the pinned manifest; a mismatch is deleted from the cache and
 * so is downloaded again through the verifying fetch.
 */
async function verifyCachedFiles(modelId: string, onProgress?: (progress: NativeModelProgress) => void): Promise<void> {
  if (cacheVerifiedModels.has(modelId)) return;
  const manifest = nativeModelManifest(modelId);
  if (!manifest) throw nativeError('this model has no pinned file manifest');
  if ('caches' in globalThis) {
    const assets = await globalThis.caches.open(NATIVE_TRANSFORMERS_CACHE_KEY);
    const verified = await globalThis.caches.open(NATIVE_MODEL_VERIFICATION_CACHE).catch(() => null);
    const result = await verifyCachedModelFiles(manifest, assets, verified, (file) => onProgress?.({ status: 'verify', file: file.path, detail: 'Verifying a downloaded model file' }));
    if (result.removed > 0) onProgress?.({ status: 'verify', detail: `${result.removed} cached model file(s) did not match the pinned manifest and will be downloaded again` });
  }
  cacheVerifiedModels.add(modelId);
}
async function loadRuntime(wasmPaths: { wasm: string; mjs: string }): Promise<TransformersRuntime> {
  const runtime = (await import('@huggingface/transformers')) as unknown as TransformersRuntime;
  configure(runtime, wasmPaths);
  return runtime;
}

function vector(value: unknown): number[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((item) => typeof item === 'number' && Number.isFinite(item))) throw nativeError('embedding model returned an invalid vector');
  return value as number[];
}

function vectors(value: unknown, count: number): number[][] {
  if (!Array.isArray(value) || value.length !== count) throw nativeError('embedding model returned an unexpected vector count');
  const output = value.map(vector);
  const dimension = output[0]?.length ?? 0;
  if (dimension === 0 || output.some((item) => item.length !== dimension)) throw nativeError('embedding model returned inconsistent vector dimensions');
  return output;
}

/**
 * The chat-template view of the transcript (OpenAI-style tool calls). Attached
 * images become image parts of the latest user message.
 */
function conversation(messages: readonly NativeChatMessage[], imageCount = 0): unknown[] {
  let latestUser = -1;
  messages.forEach((message, index) => {
    if (message.role === 'user') latestUser = index;
  });
  return messages.map((message, index) => ({
    role: message.role,
    content: imageCount > 0 && index === latestUser ? [...Array.from({ length: imageCount }, () => ({ type: 'image' })), { type: 'text', text: message.content }] : message.content,
    ...(message.toolCalls === undefined ? {} : { tool_calls: message.toolCalls.map((call) => ({ type: 'function', function: { name: call.function.name, arguments: call.function.arguments } })) }),
    ...(message.toolName === undefined ? {} : { name: message.toolName }),
  }));
}

/** Thinking stays off: a short local reply should not spend its budget reasoning first. */
function templateOptions(tools: readonly NativeToolDefinition[] | undefined): ChatTemplateOptions {
  return { add_generation_prompt: true, enable_thinking: false, tokenize: false, ...(tools === undefined || tools.length === 0 ? {} : { tools: [...tools] }) };
}

function inputLength(inputs: TokenizedPrompt, what: string): number {
  const dimensions = inputs.input_ids?.dims;
  const length = Array.isArray(dimensions) ? dimensions.at(-1) : undefined;
  if (!Number.isSafeInteger(length) || (length as number) < 1) throw nativeError(`${what} returned invalid input ids`);
  return length as number;
}

function assertPromptFits(length: number, onProgress?: (progress: NativeModelProgress) => void): void {
  onProgress?.({ status: 'generation:prompt-ready', detail: `${length} input tokens` });
  if (length > NATIVE_CHAT_MAX_PROMPT_TOKENS) {
    throw nativeError(`chat prompt has ${length} input tokens; native WebGPU supports at most ${NATIVE_CHAT_MAX_PROMPT_TOKENS}. Start a new chat or ask a narrower question.`);
  }
}

/** Shared per-generation wiring: streamed visible text, token counting, interrupt and truncation. */
function generationControls(runtime: TransformersRuntime, tokenizer: ChatTokenizer | undefined, options: NativeGenerateOptions) {
  const maxNewTokens = options.maxNewTokens ?? NATIVE_CHAT_MAX_NEW_TOKENS;
  if (!Number.isSafeInteger(maxNewTokens) || maxNewTokens < 1 || maxNewTokens > 4_096) throw nativeError('invalid reply length limit');
  const startedAt = Date.now();
  const filter = new NativeVisibleTextFilter();
  const stop = new runtime.InterruptableStoppingCriteria();
  let tokens = 0;
  let interrupted = false;
  const report = (status: string): void => options.onProgress?.({ status, tokens, elapsedMs: Date.now() - startedAt });
  options.onInterruptible?.(() => {
    interrupted = true;
    stop.interrupt();
  });
  // Only token counts go to progress: note and model text never reach the console.
  const streamer = tokenizer
    ? new runtime.TextStreamer(tokenizer, {
      skip_prompt: true,
      skip_special_tokens: true,
      callback_function: (text) => {
        const visible = filter.push(text);
        if (visible !== '') options.onText?.(visible);
      },
      token_callback_function: () => {
        tokens += 1;
        if (tokens === 1) report('generation:first-token');
        else if (tokens % 8 === 0) report('generation:token');
      },
    })
    : undefined;
  report(streamer ? 'generation:start' : 'generation:no-streamer');
  return {
    maxNewTokens,
    stop,
    streamer,
    finish(raw: string): NativeChatGeneration {
      const tail = filter.flush();
      if (tail !== '') options.onText?.(tail);
      report('generation:complete');
      const parsed = parseNativeAssistantText(raw);
      const truncated = !interrupted && streamer !== undefined && tokens >= maxNewTokens;
      if (parsed.text === '' && parsed.toolCalls.length === 0 && !interrupted && parsed.thinking === undefined) throw nativeError('chat model returned no assistant message');
      return { ...parsed, ...(truncated ? { truncated: true } : {}), ...(interrupted ? { interrupted: true } : {}) };
    },
  };
}

/** Browser-worker only wrapper around the two fixed, official HF ONNX models. */
export type NativeHuggingFaceEmbedder = { embed(texts: readonly string[]): Promise<number[][]>; dispose(): void };
export type NativeHuggingFaceGenerator = {
  generate(messages: readonly NativeChatMessage[], tools?: readonly NativeToolDefinition[], options?: NativeGenerateOptions): Promise<NativeChatGeneration>;
  dispose(): void;
};
/** Counts prompt tokens exactly as generation would, without a WebGPU session. */
export type NativeChatTokenCounter = { count(messages: readonly NativeChatMessage[], tools?: readonly NativeToolDefinition[], images?: readonly NativeChatImage[]): Promise<number> };

function base64Bytes(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Decodes attached images and scales each so its longest side is at most NATIVE_IMAGE_MAX_SIDE. */
async function loadImages(runtime: TransformersRuntime, images: readonly NativeChatImage[] | undefined): Promise<RawImageLike[]> {
  if (!images || images.length === 0) return [];
  if (images.length > NATIVE_CHAT_MAX_IMAGES) throw nativeError(`at most ${NATIVE_CHAT_MAX_IMAGES} images can be attached`);
  const loaded: RawImageLike[] = [];
  for (const image of images) {
    if (!NATIVE_CHAT_IMAGE_MEDIA_TYPES.includes(image.mediaType) || typeof image.data !== 'string' || image.data.length > NATIVE_CHAT_MAX_IMAGE_CHARS) throw nativeError('an attached image is not a supported PNG, JPEG, WebP or GIF');
    const bytes = base64Bytes(image.data);
    const raw = await runtime.RawImage.fromBlob(new Blob([bytes as BlobPart], { type: image.mediaType }));
    const scale = Math.min(1, NATIVE_IMAGE_MAX_SIDE / Math.max(raw.width, raw.height));
    loaded.push(scale < 1 ? await raw.resize(Math.max(1, Math.round(raw.width * scale)), Math.max(1, Math.round(raw.height * scale))) : raw);
  }
  return loaded;
}

/** Loads only Qwen3-Embedding. RAG must not pull the chat model. */
export async function createNativeHuggingFaceEmbedder(wasmPaths: { wasm: string; mjs: string }, onProgress?: (progress: NativeModelProgress) => void): Promise<NativeHuggingFaceEmbedder> {
  const runtime = await loadRuntime(wasmPaths);
  await verifyCachedFiles(NATIVE_RAG_EMBEDDING_MODEL.id, onProgress);
  const embedding = await runtime.pipeline('feature-extraction', NATIVE_RAG_EMBEDDING_MODEL.id, { revision: NATIVE_RAG_EMBEDDING_MODEL.revision, device: 'webgpu', dtype: NATIVE_RAG_EMBEDDING_MODEL.dtype, ...(onProgress === undefined ? {} : { progress_callback: onProgress }) });
  return {
    async embed(texts: readonly string[]): Promise<number[][]> {
      if (texts.length === 0) return [];
      const tensor = await embedding([...texts], { pooling: 'last_token', normalize: true });
      try {
        return vectors(tensor.tolist(), texts.length);
      } finally {
        tensor.dispose?.();
      }
    },
    dispose(): void {
      embedding.dispose?.();
    },
  };
}

/** Tokenizer/processor only: the same chat template and tokens as generation, no GPU memory. */
export async function createNativeChatTokenCounter(model: NativeChatModel, wasmPaths: { wasm: string; mjs: string }): Promise<NativeChatTokenCounter> {
  const runtime = await loadRuntime(wasmPaths);
  await verifyCachedFiles(model.id);
  if (model.loader === 'qwen3_5') {
    const processor = await runtime.AutoProcessor.from_pretrained(model.id, { revision: model.revision });
    return {
      async count(messages, tools, images) {
        const loaded = await loadImages(runtime, images);
        const prompt = processor.apply_chat_template(conversation(messages, loaded.length), templateOptions(tools));
        return inputLength(await (loaded.length > 0 ? processor(prompt, loaded) : processor(prompt)), 'chat processor');
      },
    };
  }
  const tokenizer = await runtime.AutoTokenizer.from_pretrained(model.id, { revision: model.revision });
  if (!tokenizer.apply_chat_template) throw nativeError('chat tokenizer has no chat template');
  const apply = tokenizer.apply_chat_template.bind(tokenizer);
  return {
    async count(messages, tools, images) {
      if (images && images.length > 0) throw nativeError('this model reads text only');
      return inputLength(await tokenizer(apply(conversation(messages), templateOptions(tools)), { add_special_tokens: false }), 'chat tokenizer');
    },
  };
}

/** Loads one approved chat model. Normal chat never pulls the embedding model. */
export async function createNativeHuggingFaceGenerator(model: NativeChatModel, wasmPaths: { wasm: string; mjs: string }, onProgress?: (progress: NativeModelProgress) => void): Promise<NativeHuggingFaceGenerator> {
  const runtime = await loadRuntime(wasmPaths);
  await verifyCachedFiles(model.id, onProgress);
  if (model.loader === 'text-generation') {
    const generator = await runtime.pipeline('text-generation', model.id, {
      revision: model.revision,
      device: 'webgpu',
      dtype: model.dtype,
      ...(onProgress === undefined ? {} : { progress_callback: onProgress }),
    });
    const tokenizer = generator.tokenizer;
    if (!tokenizer?.apply_chat_template) throw nativeError('chat tokenizer has no chat template');
    const apply = tokenizer.apply_chat_template.bind(tokenizer);
    return {
      async generate(messages, tools, options = {}) {
        if (options.images && options.images.length > 0) throw nativeError('this model reads text only');
        // The template is applied here (not by the pipeline) so thinking can be
        // turned off and the prompt is exactly what was counted.
        const prompt = apply(conversation(messages), templateOptions(tools));
        assertPromptFits(inputLength(await tokenizer(prompt, { add_special_tokens: false }), 'chat tokenizer'), options.onProgress);
        const controls = generationControls(runtime, tokenizer, options);
        const output = await generator(prompt, {
          max_new_tokens: controls.maxNewTokens,
          do_sample: false,
          return_full_text: false,
          add_special_tokens: false,
          stopping_criteria: controls.stop,
          ...(controls.streamer === undefined ? {} : { streamer: controls.streamer }),
        });
        const first = Array.isArray(output) ? (output[0] as { generated_text?: unknown } | undefined) : undefined;
        return controls.finish(typeof first?.generated_text === 'string' ? first.generated_text : '');
      },
      dispose(): void {
        generator.dispose?.();
      },
    };
  }
  const [processor, chat] = await Promise.all([
    runtime.AutoProcessor.from_pretrained(model.id, { revision: model.revision, ...(onProgress === undefined ? {} : { progress_callback: onProgress }) }),
    runtime.Qwen3_5ForConditionalGeneration.from_pretrained(model.id, {
      revision: model.revision,
      device: 'webgpu',
      // This is the exact text/VLM dtype layout in Hugging Face's Qwen3.5
      // Transformers.js quickstart. There is intentionally no CPU/WASM path.
      dtype: { embed_tokens: 'q4', vision_encoder: 'fp16', decoder_model_merged: 'q4' },
      ...(onProgress === undefined ? {} : { progress_callback: onProgress }),
    }),
  ]);
  return {
    async generate(messages, tools, options = {}) {
      const images = await loadImages(runtime, options.images);
      const prompt = processor.apply_chat_template(conversation(messages, images.length), templateOptions(tools));
      const inputs = await (images.length > 0 ? processor(prompt, images) : processor(prompt));
      const promptLength = inputLength(inputs, 'chat processor');
      assertPromptFits(promptLength, options.onProgress);
      const controls = generationControls(runtime, processor.tokenizer, options);
      const output = await chat.generate({
        ...inputs,
        max_new_tokens: controls.maxNewTokens,
        do_sample: false,
        stopping_criteria: controls.stop,
        ...(controls.streamer === undefined ? {} : { streamer: controls.streamer }),
      });
      return controls.finish(processor.batch_decode(output.slice(null, [promptLength, null]), { skip_special_tokens: true })[0] ?? '');
    },
    dispose(): void {
      chat.dispose?.();
    },
  };
}
