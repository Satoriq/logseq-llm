import { isInstalled, modelInstallState } from './model-install.ts';
import {
  loadTransformersExports,
  NATIVE_TRANSFORMERS_CACHE_KEY,
  verifyCachedFiles,
} from './native-huggingface-runtime.ts';
import type { NativeModelProgress } from './native-huggingface-runtime.ts';
import { nativeModelManifest } from './native-model-manifests.ts';
import { speechNotInstalledMessage } from './native-speech-files.ts';
import type { NativeSpeechTranscriber } from './native-speech-runtime.ts';
import {
  COHERE_DECODER_PROMPT,
  COHERE_MAX_NEW_TOKENS,
  COHERE_SPEECH_MODEL,
  COHERE_V1_MODEL_TYPE,
  COHERE_V2_DECODER_KEYS,
} from '../speech/cohere-speech-constants.ts';
import { splitSpeechSegments } from '../speech/speech-segments.ts';

/**
 * Cohere Transcribe 2 Nano in the GPU worker, through transformers.js on
 * WebGPU. The mic never downloads: the files must already be in the cache
 * (installed from the settings), where each is checked against the pinned
 * manifest before the model loads. Audio in, text out.
 */

/** transformers.js's own names. They are the library's, so they stay data rather than our identifiers. */
const FROM_PRETRAINED = 'from_pretrained';
const CONVERT_TOKENS_TO_IDS = 'convert_tokens_to_ids';
const TRANSFORMERS_EXPORT = {
  config: 'AutoConfig',
  tokenizer: 'AutoTokenizer',
  featureExtractor: 'AutoFeatureExtractor',
  model: 'CohereAsrForConditionalGeneration',
  tensor: 'Tensor',
} as const;
const TRANSFORMERS_OPTION = {
  progress: 'progress_callback',
  decoderPrompt: 'decoder_input_ids',
  maxNewTokens: 'max_new_tokens',
  skipSpecialTokens: 'skip_special_tokens',
  modelType: 'model_type',
  decoderConfig: 'decoder_config',
} as const;

type TransformersOptions = Record<string, unknown>;
type Pretrained<Loaded> = { [FROM_PRETRAINED](model: string, options: TransformersOptions): Promise<Loaded> };
type CohereConfig = Record<string, unknown>;
type CohereTokenizer = {
  [CONVERT_TOKENS_TO_IDS](tokens: readonly string[]): unknown[];
  decode(ids: unknown, options: TransformersOptions): string;
};
type FeatureExtractor = (audio: Float32Array) => Promise<TransformersOptions>;
type CohereModel = {
  generate(inputs: TransformersOptions): Promise<{ tolist(): unknown[] }>;
  dispose(): Promise<unknown>;
};
type CohereExports = {
  [TRANSFORMERS_EXPORT.config]: Pretrained<CohereConfig>;
  [TRANSFORMERS_EXPORT.tokenizer]: Pretrained<CohereTokenizer>;
  [TRANSFORMERS_EXPORT.featureExtractor]: Pretrained<FeatureExtractor>;
  [TRANSFORMERS_EXPORT.model]: Pretrained<CohereModel>;
  [TRANSFORMERS_EXPORT.tensor]: new (type: 'int64', data: BigInt64Array, dims: readonly number[]) => unknown;
};
type WasmPaths = { wasm: string; mjs: string };
type LoadedCohere = {
  exports: CohereExports;
  model: CohereModel;
  tokenizer: CohereTokenizer;
  extractor: FeatureExtractor;
  prompt: BigInt64Array;
};

/**
 * The fields transformers.js's first-generation Cohere classes read, taken
 * from Nano's config: its model_type, and the decoder sizes v2 keeps under
 * decoder_config (without them the decoder's cache inputs go missing).
 */
export function cohereV1ConfigFields(config: CohereConfig): CohereConfig {
  const decoder = config[TRANSFORMERS_OPTION.decoderConfig];
  if (typeof decoder !== 'object' || decoder === null) throw new Error("Nano's config.json has no decoder_config.");

  const sizes = decoder as Record<string, unknown>;
  const missing = COHERE_V2_DECODER_KEYS.filter((key) => !Number.isSafeInteger(sizes[key]));
  if (missing.length > 0) throw new Error(`Nano's decoder_config lacks ${missing.join(', ')}.`);

  return Object.fromEntries([
    [TRANSFORMERS_OPTION.modelType, COHERE_V1_MODEL_TYPE],
    ...COHERE_V2_DECODER_KEYS.map((key) => [key, sizes[key]]),
  ]) as CohereConfig;
}

/** The decoder prompt's token ids; every prompt token must be in Nano's vocabulary. */
export function cohereDecoderPromptIds(ids: readonly unknown[]): BigInt64Array {
  const known = ids.length === COHERE_DECODER_PROMPT.length && ids.every((id) => Number.isSafeInteger(id));
  if (!known) throw new Error("Nano's tokenizer lacks a token of the decoder prompt.");

  return BigInt64Array.from(ids, (id) => BigInt(id as number));
}

async function assertInstalled(onProgress?: (progress: NativeModelProgress) => void): Promise<void> {
  const manifest = nativeModelManifest(COHERE_SPEECH_MODEL.id);
  if (!manifest) throw new Error(`${COHERE_SPEECH_MODEL.label} has no pinned file manifest.`);
  if (!('caches' in globalThis)) throw new Error('This window has no model cache.');

  await verifyCachedFiles(COHERE_SPEECH_MODEL.id, onProgress);
  const assets = await globalThis.caches.open(NATIVE_TRANSFORMERS_CACHE_KEY);

  if (!isInstalled(await modelInstallState(manifest, assets))) {
    throw new Error(speechNotInstalledMessage(COHERE_SPEECH_MODEL.label));
  }
}

async function loadCohere(
  wasmPaths: WasmPaths,
  onProgress?: (progress: NativeModelProgress) => void,
): Promise<LoadedCohere> {
  const exports = await loadTransformersExports<CohereExports>(wasmPaths);
  const pinned = { revision: COHERE_SPEECH_MODEL.revision };
  const config = await exports.AutoConfig.from_pretrained(COHERE_SPEECH_MODEL.id, pinned);
  // A copy would lose the config's class, which the loader reads; this object is ours alone.
  Object.assign(config, cohereV1ConfigFields(config));
  const model = await exports.CohereAsrForConditionalGeneration.from_pretrained(COHERE_SPEECH_MODEL.id, {
    ...pinned,
    config,
    dtype: COHERE_SPEECH_MODEL.dtype,
    device: 'webgpu',
    [TRANSFORMERS_OPTION.progress]: onProgress,
  });
  const tokenizer = await exports.AutoTokenizer.from_pretrained(COHERE_SPEECH_MODEL.id, pinned);
  const extractor = await exports.AutoFeatureExtractor.from_pretrained(COHERE_SPEECH_MODEL.id, pinned);
  const prompt = cohereDecoderPromptIds(tokenizer.convert_tokens_to_ids(COHERE_DECODER_PROMPT));
  return { exports, model, tokenizer, extractor, prompt };
}

async function transcribeSegment(cohere: LoadedCohere, samples: Float32Array): Promise<string> {
  const features = await cohere.extractor(samples);
  const prompt = new cohere.exports.Tensor('int64', cohere.prompt.slice(), [1, cohere.prompt.length]);
  const output = await cohere.model.generate({
    ...features,
    [TRANSFORMERS_OPTION.decoderPrompt]: prompt,
    [TRANSFORMERS_OPTION.maxNewTokens]: COHERE_MAX_NEW_TOKENS,
  });
  const [tokens] = output.tolist();
  return cohere.tokenizer.decode(tokens, { [TRANSFORMERS_OPTION.skipSpecialTokens]: true }).trim();
}

export async function createCohereSpeechTranscriber(
  wasmPaths: WasmPaths,
  onProgress?: (progress: NativeModelProgress) => void,
): Promise<NativeSpeechTranscriber> {
  await assertInstalled(onProgress);
  const cohere = await loadCohere(wasmPaths, onProgress);
  onProgress?.({ status: 'speech:ready' });
  return {
    async transcribe(samples: Float32Array): Promise<string> {
      const texts: string[] = [];
      for (const segment of splitSpeechSegments(samples)) texts.push(await transcribeSegment(cohere, segment));
      return texts.filter((text) => text !== '').join(' ');
    },
    async dispose(): Promise<void> {
      await cohere.model.dispose();
    },
  };
}
