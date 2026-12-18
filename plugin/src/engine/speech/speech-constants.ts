/**
 * Fixed numbers of the Parakeet TDT 0.6B family (Parakeet Ultra's ONNX build).
 * They come from the model's config.json and the conversion's README: the
 * NeMo `AudioToMelSpectrogramPreprocessor` at inference (no dither), an 8×
 * subsampling FastConformer encoder, and a TDT decoder whose joint network
 * scores 8,192 word pieces, a blank, and five frame durations.
 */

/** The model hears 16 kHz mono audio. */
export const SPEECH_SAMPLE_RATE_HZ = 16_000;

// ---------- log-mel features (NeMo preprocessor) ----------

export const SPEECH_PREEMPHASIS = 0.97;
export const SPEECH_FFT_SIZE = 512;
/** 25 ms Hann window, centred inside the 512-point FFT frame. */
export const SPEECH_WINDOW_SIZE = 400;
/** 10 ms between frames. */
export const SPEECH_HOP_SIZE = 160;
export const SPEECH_MEL_BINS = 128;
/** 2^-24, added before the logarithm so silence never reaches log(0). */
export const SPEECH_LOG_GUARD = 5.960464477539063e-8;
/** Added to each feature's standard deviation before normalizing. */
export const SPEECH_NORMALIZE_EPSILON = 1e-5;

// ---------- encoder ----------

/** Each encoder frame covers 8 feature frames (80 ms). */
export const SPEECH_SUBSAMPLING_FACTOR = 8;
export const SPEECH_ENCODER_DIMENSIONS = 1024;

// ---------- TDT decoder ----------

/** Word pieces 0–8191 and the blank (8192). */
export const SPEECH_VOCABULARY_SIZE = 8193;
export const SPEECH_BLANK_TOKEN_ID = 8192;
/** Each decision may advance 0 … 4 encoder frames. */
const SPEECH_MAX_TDT_DURATION = 4;
export const SPEECH_TDT_DURATIONS: readonly number[] = Array.from(
  { length: SPEECH_MAX_TDT_DURATION + 1 },
  (_, duration) => duration,
);
/** After this many word pieces on one frame, the decoder moves on regardless. */
export const SPEECH_MAX_TOKENS_PER_FRAME = 10;
const SPEECH_DECODER_LAYERS = 2;
const SPEECH_DECODER_HIDDEN_SIZE = 640;
/** The prediction network's two LSTM states: layers × batch 1 × hidden size. */
export const SPEECH_DECODER_STATE_SHAPE: readonly number[] = [SPEECH_DECODER_LAYERS, 1, SPEECH_DECODER_HIDDEN_SIZE];

// ---------- recordings ----------

/** A quarter of a second: shorter clips hold no word the model can find. */
export const MIN_SPEECH_SAMPLES = 4000;
/** The encoder's attention grows with the square of its input, so long dictation is cut into pieces. */
export const MAX_SPEECH_SEGMENT_SECONDS = 30;
/** A cut is placed at the quietest moment of this last stretch of a piece. */
export const SPEECH_CUT_SEARCH_SECONDS = 5;
/** Loudness is compared over 50 ms windows when looking for a pause. */
export const SPEECH_CUT_WINDOW_SAMPLES = 800;
/** One dictation stops by itself after five minutes. */
export const MAX_DICTATION_SECONDS = 300;
export const MAX_SPEECH_SAMPLES = MAX_DICTATION_SECONDS * SPEECH_SAMPLE_RATE_HZ;

// ---------- the model ----------

/**
 * The default voice model (speech-models.ts lists both): Parakeet Ultra (Moondream's
 * post-trained NVIDIA Parakeet TDT 0.6B v3, 25 European languages), in a
 * community ONNX build made for ONNX Runtime Web on WebGPU: 4-bit encoder with
 * its attention decomposed into plain operations, fp32 decoder and joint
 * network. CC BY 4.0: NVIDIA (original), Moondream (Parakeet Ultra),
 * maaaaat (ONNX export) and ryusei.io (WebGPU build).
 *
 * Pinned like every browser-local model: the commit, and the size and
 * SHA-256 of each file, live in native-model-manifests.ts.
 */
export const PARAKEET_SPEECH_MODEL = {
  id: 'ryusei-46/parakeet-ultra-ONNX-WebGPU',
  label: 'Parakeet Ultra',
  revision: '9c2bb9b',
  commit: '9c2bb9be4df050e495f0765470fff9335d8a3bd0',
  encoderPath: 'int4/encoder.onnx',
  encoderDataPath: 'int4/encoder.onnx.data',
  /** The encoder graph names its weights file by this bare name. */
  encoderDataName: 'encoder.onnx.data',
  decoderPath: 'fp32/decoder_joint.onnx',
  vocabularyPath: 'vocab.txt',
} as const;
