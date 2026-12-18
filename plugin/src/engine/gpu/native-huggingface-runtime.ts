import type { NativeChatModel } from './native-chat-models-constants.ts';
import { NATIVE_RAG_EMBEDDING_MODEL } from './native-models.ts';
import type {
  NativeChatImage,
  NativeChatMessage,
  NativeToolDefinition,
  NativeChatGeneration,
  NativeModelProgress,
  NativeGenerateOptions,
} from './native-chat-types.ts';
import { nativeError, verifyCachedFiles, loadRuntime } from './transformers-runtime.ts';
import { conversation, templateOptions, inputLength, assertPromptFits, loadImages } from './native-chat-prompt.ts';
import type { TransformersRuntime } from './transformers-runtime.ts';
import { GenerationRun } from './generation-run.ts';

export { verifyCachedFiles, loadTransformersExports } from './transformers-runtime.ts';

export type {
  NativeChatImage,
  NativeChatPrompt,
  NativeChatMessage,
  NativeToolDefinition,
  NativeToolCall,
  NativeChatGeneration,
  NativeModelProgress,
  NativeGenerateOptions,
} from './native-chat-types.ts';

export {
  NATIVE_RAG_EMBEDDING_MODEL,
  NATIVE_CHAT_MODEL,
  nativeChatModel,
  NATIVE_HUGGINGFACE_MODEL_IDS,
  NATIVE_TRANSFORMERS_CACHE_KEY,
  NATIVE_CHAT_MAX_PROMPT_TOKENS,
  NATIVE_CHAT_MAX_NEW_TOKENS,
  NATIVE_CHAT_MAX_IMAGES,
  NATIVE_CHAT_IMAGE_MEDIA_TYPES,
  NATIVE_CHAT_MAX_IMAGE_CHARS,
  NATIVE_IMAGE_MAX_SIDE,
} from './native-models.ts';

export { NATIVE_CHAT_MODELS } from './native-chat-models-constants.ts';

export type { NativeChatModel } from './native-chat-models-constants.ts';

function parseVector(value: unknown): number[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    !value.every((item) => typeof item === 'number' && Number.isFinite(item))
  ) {
    throw nativeError('embedding model returned an invalid vector');
  }

  return value as number[];
}

function parseVectors(value: unknown, count: number): number[][] {
  if (!Array.isArray(value) || value.length !== count) {
    throw nativeError('embedding model returned an unexpected vector count');
  }

  const output = value.map(parseVector);
  const dimension = output[0]?.length ?? 0;

  if (dimension === 0 || output.some((item) => item.length !== dimension)) {
    throw nativeError('embedding model returned inconsistent vector dimensions');
  }

  return output;
}

/** Browser-worker only wrapper around the two fixed, official HF ONNX models. */
export type NativeHuggingFaceEmbedder = { embed(texts: readonly string[]): Promise<number[][]>; dispose(): void };

export type NativeHuggingFaceGenerator = {
  generate(
    messages: readonly NativeChatMessage[],
    tools?: readonly NativeToolDefinition[],
    options?: NativeGenerateOptions,
  ): Promise<NativeChatGeneration>;
  dispose(): void;
};

/** Counts prompt tokens exactly as generation would, without a WebGPU session. */
export type NativeChatTokenCounter = {
  count(
    messages: readonly NativeChatMessage[],
    tools?: readonly NativeToolDefinition[],
    images?: readonly NativeChatImage[],
  ): Promise<number>;
};

/** Loads only Qwen3-Embedding. RAG must not pull the chat model. */
export async function createNativeHuggingFaceEmbedder(
  wasmPaths: { wasm: string; mjs: string },
  onProgress?: (progress: NativeModelProgress) => void,
): Promise<NativeHuggingFaceEmbedder> {
  const runtime = await loadRuntime(wasmPaths);
  await verifyCachedFiles(NATIVE_RAG_EMBEDDING_MODEL.id, onProgress);
  const embedding = await runtime.pipeline('feature-extraction', NATIVE_RAG_EMBEDDING_MODEL.id, {
    revision: NATIVE_RAG_EMBEDDING_MODEL.revision,
    device: 'webgpu',
    dtype: NATIVE_RAG_EMBEDDING_MODEL.dtype,
    ...(onProgress === undefined ? {} : { progress_callback: onProgress }),
  });
  return {
    async embed(texts: readonly string[]): Promise<number[][]> {
      if (texts.length === 0) return [];

      const tensor = await embedding([...texts], { pooling: 'last_token', normalize: true });

      try {
        return parseVectors(tensor.tolist(), texts.length);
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
export async function createNativeChatTokenCounter(
  model: NativeChatModel,
  wasmPaths: { wasm: string; mjs: string },
): Promise<NativeChatTokenCounter> {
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

      return inputLength(
        await tokenizer(apply(conversation(messages), templateOptions(tools)), { add_special_tokens: false }),
        'chat tokenizer',
      );
    },
  };
}

type ModelLoad = {
  runtime: TransformersRuntime;
  model: NativeChatModel;
  /** The loader's own progress option, when someone listens. */
  progressOption: { progress_callback?: (progress: NativeModelProgress) => void };
};

/** The reply length, stopping and streaming options both loaders take. */
function decodingOptions(run: GenerationRun) {
  return {
    max_new_tokens: run.maxNewTokens,
    do_sample: false as const,
    stopping_criteria: run.stop,
    ...(run.streamer === undefined ? {} : { streamer: run.streamer }),
  };
}

function firstGeneratedText(output: unknown): string {
  const first = Array.isArray(output) ? (output[0] as { generated_text?: unknown } | undefined) : undefined;
  return typeof first?.generated_text === 'string' ? first.generated_text : '';
}

async function createTextGenerator({ runtime, model, progressOption }: ModelLoad): Promise<NativeHuggingFaceGenerator> {
  const generator = await runtime.pipeline('text-generation', model.id, {
    revision: model.revision,
    device: 'webgpu',
    dtype: model.dtype,
    ...progressOption,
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
      assertPromptFits(
        inputLength(await tokenizer(prompt, { add_special_tokens: false }), 'chat tokenizer'),
        options.onProgress,
      );
      const run = new GenerationRun(runtime, tokenizer, options);
      const output = await generator(prompt, {
        ...decodingOptions(run),
        return_full_text: false,
        add_special_tokens: false,
      });
      return run.finish(firstGeneratedText(output));
    },
    dispose(): void {
      generator.dispose?.();
    },
  };
}

async function createVisionGenerator({
  runtime,
  model,
  progressOption,
}: ModelLoad): Promise<NativeHuggingFaceGenerator> {
  const [processor, chat] = await Promise.all([
    runtime.AutoProcessor.from_pretrained(model.id, { revision: model.revision, ...progressOption }),
    runtime.Qwen3_5ForConditionalGeneration.from_pretrained(model.id, {
      revision: model.revision,
      device: 'webgpu',
      // This is the exact text/VLM dtype layout in Hugging Face's Qwen3.5
      // Transformers.js quickstart. There is intentionally no CPU/WASM path.
      dtype: { embed_tokens: 'q4', vision_encoder: 'fp16', decoder_model_merged: 'q4' },
      ...progressOption,
    }),
  ]);
  return {
    async generate(messages, tools, options = {}) {
      const images = await loadImages(runtime, options.images);
      const prompt = processor.apply_chat_template(conversation(messages, images.length), templateOptions(tools));
      const inputs = await (images.length > 0 ? processor(prompt, images) : processor(prompt));
      const promptLength = inputLength(inputs, 'chat processor');
      assertPromptFits(promptLength, options.onProgress);
      const run = new GenerationRun(runtime, processor.tokenizer, options);
      const output = await chat.generate({ ...inputs, ...decodingOptions(run) });
      const reply = output.slice(null, [promptLength, null]);
      return run.finish(processor.batch_decode(reply, { skip_special_tokens: true })[0] ?? '');
    },
    dispose(): void {
      chat.dispose?.();
    },
  };
}

/** Loads one approved chat model. Normal chat never pulls the embedding model. */
export async function createNativeHuggingFaceGenerator(
  model: NativeChatModel,
  wasmPaths: { wasm: string; mjs: string },
  onProgress?: (progress: NativeModelProgress) => void,
): Promise<NativeHuggingFaceGenerator> {
  const runtime = await loadRuntime(wasmPaths);
  await verifyCachedFiles(model.id, onProgress);
  const load: ModelLoad = {
    runtime,
    model,
    progressOption: onProgress === undefined ? {} : { progress_callback: onProgress },
  };
  return model.loader === 'text-generation' ? createTextGenerator(load) : createVisionGenerator(load);
}
