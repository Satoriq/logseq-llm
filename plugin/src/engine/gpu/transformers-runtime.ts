import { NATIVE_MODEL_VERIFICATION_CACHE, verifyCachedModelFiles, verifyingModelFetch } from './native-model-fetch.ts';
import { nativeModelManifest } from './native-model-manifests.ts';
import { NATIVE_TRANSFORMERS_CACHE_KEY } from './native-models.ts';
import type { NativeModelProgress } from './native-chat-types.ts';

/** Loads transformers.js so that it only reads pinned, verified model files. */

type TensorLike = { tolist(): unknown[]; dispose?: () => void };

type EmbeddingPipeline = {
  (texts: string | string[], options: { pooling: 'last_token'; normalize: true }): Promise<TensorLike>;
  dispose?: () => void;
};

export type ChatTemplateOptions = {
  add_generation_prompt: true;
  enable_thinking?: false;
  tools?: unknown[];
  tokenize?: false;
};

export type TokenizedPrompt = { input_ids?: { dims?: unknown } };

type ChatProcessor = {
  apply_chat_template(messages: unknown[], options: ChatTemplateOptions): string;
  (prompt: string, images?: unknown[]): Promise<TokenizedPrompt>;
  batch_decode(tokens: unknown, options: { skip_special_tokens: true }): string[];
  tokenizer?: ChatTokenizer;
};

export type ChatTokenizer = {
  all_special_ids: readonly number[];
  decode(tokens: unknown, options: { skip_special_tokens: true }): string;
  apply_chat_template?(messages: unknown[], options: ChatTemplateOptions): string;
  (prompt: string, options?: { add_special_tokens?: boolean }): Promise<TokenizedPrompt> | TokenizedPrompt;
};

type ChatTensor = { slice(...slices: unknown[]): unknown };

export type StoppingCriteria = { interrupt(): void };

type ChatModel = {
  generate(options: Record<string, unknown>): Promise<ChatTensor>;
  dispose?: () => void;
};

type TextGenerationPipeline = {
  tokenizer?: ChatTokenizer;
  (
    prompt: string,
    options: {
      max_new_tokens: number;
      do_sample: false;
      return_full_text: false;
      add_special_tokens: false;
      streamer?: unknown;
      stopping_criteria?: StoppingCriteria;
    },
  ): Promise<unknown>;
  dispose?: () => void;
};

export type TransformersRuntime = {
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
  pipeline(
    task: 'feature-extraction',
    model: string,
    options: {
      revision: string;
      device: 'webgpu';
      dtype: string;
      progress_callback?: (progress: NativeModelProgress) => void;
    },
  ): Promise<EmbeddingPipeline>;
  pipeline(
    task: 'text-generation',
    model: string,
    options: {
      revision: string;
      device: 'webgpu';
      dtype: string;
      progress_callback?: (progress: NativeModelProgress) => void;
    },
  ): Promise<TextGenerationPipeline>;
  AutoProcessor: {
    from_pretrained(
      model: string,
      options: { revision: string; progress_callback?: (progress: NativeModelProgress) => void },
    ): Promise<ChatProcessor>;
  };
  AutoTokenizer: {
    from_pretrained(
      model: string,
      options: { revision: string; progress_callback?: (progress: NativeModelProgress) => void },
    ): Promise<ChatTokenizer>;
  };
  Qwen3_5ForConditionalGeneration: {
    from_pretrained(
      model: string,
      options: {
        revision: string;
        device: 'webgpu';
        dtype: { embed_tokens: 'q4'; vision_encoder: 'fp16'; decoder_model_merged: 'q4' };
        progress_callback?: (progress: NativeModelProgress) => void;
      },
    ): Promise<ChatModel>;
  };
  TextStreamer: new (
    tokenizer: ChatTokenizer,
    options: {
      skip_prompt: true;
      skip_special_tokens: true;
      callback_function: (text: string) => void;
      token_callback_function: (tokens: unknown) => void;
    },
  ) => unknown;
  InterruptableStoppingCriteria: new () => StoppingCriteria;
  RawImage: { fromBlob(blob: Blob): Promise<RawImageLike> };
};

export type RawImageLike = {
  width: number;
  height: number;
  resize(width: number, height: number): Promise<RawImageLike>;
};

export function nativeError(message: string): Error {
  return new Error(`Native Hugging Face runtime: ${message}`);
}

function configureRuntime(runtime: TransformersRuntime, wasmPaths: { wasm: string; mjs: string }): void {
  const { env } = runtime;
  env.allowRemoteModels = true;
  env.allowLocalModels = false;
  env.useFS = false;
  env.useBrowserCache = true;
  env.useFSCache = false;
  env.useWasmCache = true;
  env.cacheKey = NATIVE_TRANSFORMERS_CACHE_KEY;
  env.experimental_useCrossOriginStorage = false;
  env.logLevel = 40;
  // Only manifest-listed files at the pinned revision are fetched, and every
  // byte is checked against the pinned size and SHA-256 before it is cached.
  env.fetch = verifyingModelFetch((url, init) => globalThis.fetch(url, init), {
    cached: async (url) => {
      if (!('caches' in globalThis)) return undefined;

      return (await globalThis.caches.open(NATIVE_TRANSFORMERS_CACHE_KEY)).match(url);
    },
  });
  const { onnx } = env.backends;
  onnx.wasm ??= {};
  Object.assign(onnx.wasm, { wasmPaths, numThreads: 1, proxy: false });
}

/** Models whose already-cached files were checked against their manifest in this worker. */
const cacheVerifiedModels = new Set<string>();

/**
 * Files cached before verification existed were never checked. Hash each one
 * once against the pinned manifest; a mismatch is deleted from the cache and
 * so is downloaded again through the verifying fetch.
 */
export async function verifyCachedFiles(
  modelId: string,
  onProgress?: (progress: NativeModelProgress) => void,
): Promise<void> {
  if (cacheVerifiedModels.has(modelId)) return;

  const manifest = nativeModelManifest(modelId);
  if (!manifest) throw nativeError('this model has no pinned file manifest');

  if ('caches' in globalThis) {
    const assets = await globalThis.caches.open(NATIVE_TRANSFORMERS_CACHE_KEY);
    const verified = await globalThis.caches.open(NATIVE_MODEL_VERIFICATION_CACHE).catch(() => null);
    const result = await verifyCachedModelFiles(manifest, { assets, verified }, (file) =>
      onProgress?.({ status: 'verify', file: file.path, detail: 'Verifying a downloaded model file' }),
    );

    if (result.removed > 0) {
      onProgress?.({
        status: 'verify',
        detail: `${result.removed} cached model file(s) did not match the pinned manifest and will be downloaded again`,
      });
    }
  }

  cacheVerifiedModels.add(modelId);
}

export async function loadRuntime(wasmPaths: { wasm: string; mjs: string }): Promise<TransformersRuntime> {
  return loadTransformersExports<TransformersRuntime>(wasmPaths);
}

/**
 * transformers.js, configured to load only pinned, verified files. `Exports`
 * describes the exports the caller uses: the module itself is untyped here.
 */
export async function loadTransformersExports<Exports>(wasmPaths: { wasm: string; mjs: string }): Promise<Exports> {
  const transformers: unknown = await import('@huggingface/transformers');
  configureRuntime(transformers as TransformersRuntime, wasmPaths);
  return transformers as Exports;
}
