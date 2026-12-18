/**
 * Cohere Transcribe 2 Nano (450M parameters, Apache 2.0) in its community
 * ONNX build, loaded through transformers.js on WebGPU: q4f16 encoder and
 * merged decoder, 0.37 GB. 14 languages: Arabic, Chinese, Dutch, English,
 * French, German, Greek, Italian, Japanese, Korean, Polish, Portuguese,
 * Spanish and Vietnamese. No Ukrainian or Russian.
 *
 * transformers.js 4.3.2 knows only the first Cohere Transcribe
 * (`cohere_asr`). Nano (`cohere_asr_v2`) runs on the same classes once its
 * decoder sizes sit where those classes read them (see
 * adaptCohereV2Config), with Nano's own six-token decoder prompt.
 *
 * Pinned like every browser-local model: the commit, and the size and
 * SHA-256 of each file, live in native-model-manifests.ts.
 */
export const COHERE_SPEECH_MODEL = {
  id: 'onnx-community/cohere-transcribe-2.0-nano-ONNX',
  label: 'Cohere Transcribe 2 Nano',
  revision: '772ddbc',
  commit: '772ddbc4c50b683b944afd58dc48e1bbc9040797',
  /** transformers.js picks onnx/encoder_model_q4f16.onnx and onnx/decoder_model_merged_q4f16.onnx by this. */
  dtype: 'q4f16',
} as const;

/** The decoder settings the v1 classes read at the top level of config.json; v2 keeps them in decoder_config. */
export const COHERE_V2_DECODER_KEYS = [
  'num_hidden_layers',
  'num_attention_heads',
  'num_key_value_heads',
  'hidden_size',
  'head_dim',
] as const;

/** The model_type whose transformers.js classes run Nano. */
export const COHERE_V1_MODEL_TYPE = 'cohere_asr';

/**
 * Nano's decoder prompt (processor_config.json's prompt_template): punctuation
 * on, verbatim mode, and the language. `unklang` lets the model detect the
 * language itself, so one setting serves all 14.
 */
export const COHERE_DECODER_PROMPT: readonly string[] = [
  '▁',
  '<|startofcontext|>',
  '<|startoftranscript|>',
  '<|pnc|>',
  '<|verbatim|>',
  '<|unklang|>',
];

/**
 * generation_config.json caps a sequence at 512 tokens, prompt included. A
 * 30-second piece of fast speech is about 120 words, well under this.
 */
export const COHERE_MAX_NEW_TOKENS = 500;
