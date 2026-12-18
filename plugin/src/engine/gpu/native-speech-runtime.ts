import type * as onnxRuntime from 'onnxruntime-web/webgpu';
import { readSpeechModelFiles } from './native-speech-files.ts';
import { computeLogMelFeatures } from '../speech/log-mel-features.ts';
import {
  PARAKEET_SPEECH_MODEL,
  SPEECH_DECODER_STATE_SHAPE,
  SPEECH_ENCODER_DIMENSIONS,
  SPEECH_MEL_BINS,
} from '../speech/speech-constants.ts';
import { splitSpeechSegments } from '../speech/speech-segments.ts';
import { formatSpeechTokens, parseSpeechVocabulary } from '../speech/speech-vocabulary.ts';
import type { SpeechVocabulary } from '../speech/speech-vocabulary.ts';
import { decodeTdtGreedy } from '../speech/tdt-greedy-decoder.ts';
import type { NativeModelProgress } from './native-huggingface-runtime.ts';

/**
 * Parakeet Ultra in the GPU worker, run with ONNX Runtime Web directly (the
 * same ONNX Runtime module transformers.js imports, so one copy is bundled).
 * The encoder runs on WebGPU; the small decoder + joint network is called once
 * per decoding step, so it runs on the CPU (WASM), where a step costs no GPU
 * round trip. Audio in, text out: nothing here touches the network.
 */
export type NativeSpeechTranscriber = {
  transcribe(samples: Float32Array): Promise<string>;
  dispose(): Promise<void>;
};

type OnnxRuntime = typeof onnxRuntime;
type Tensor = onnxRuntime.Tensor;
type Session = onnxRuntime.InferenceSession;
type WasmPaths = { wasm: string; mjs: string };
type DecoderState = { first: Tensor; second: Tensor };
type IntegerType = 'int32' | 'int64';
type SpeechSessions = {
  runtime: OnnxRuntime;
  encoder: Session;
  decoder: Session;
  vocabulary: SpeechVocabulary;
  targetType: IntegerType;
  lengthType: IntegerType;
};
/** The encoder's output for one segment, laid out [1, dimensions, stride]. */
type EncodedSpeech = { frames: Float32Array; frameCount: number; dimensions: number; stride: number };
type IntegerTensorOptions = { type: IntegerType; value: number; dims: readonly number[] };

const DECODER_INPUT = {
  frame: 'encoder_outputs',
  target: 'targets',
  targetLength: 'target_length',
  firstState: 'input_states_1',
  secondState: 'input_states_2',
} as const;
const DECODER_OUTPUT = { logits: 'outputs', firstState: 'output_states_1', secondState: 'output_states_2' } as const;
const ENCODER_INPUT = { audio: 'audio_signal', length: 'length' } as const;
const ENCODER_OUTPUT = { frames: 'outputs', length: 'encoded_lengths' } as const;
const STATE_SIZE = SPEECH_DECODER_STATE_SHAPE.reduce((product, size) => product * size, 1);
const ENCODER_DIMENSION_AXIS = 1;
const ENCODER_FRAME_AXIS = 2;

async function loadRuntime(wasmPaths: WasmPaths): Promise<OnnxRuntime> {
  const runtime = await import('onnxruntime-web/webgpu');
  runtime.env.wasm.wasmPaths = wasmPaths;
  runtime.env.wasm.numThreads = 1;
  runtime.env.wasm.proxy = false;
  return runtime;
}

/** The integer type a decoder input expects; the export may use int32 or int64. */
function integerInputType(session: Session, name: string): IntegerType {
  const input = session.inputMetadata.find((metadata) => metadata.name === name);
  return input?.isTensor === true && input.type === 'int64' ? 'int64' : 'int32';
}

function createIntegerTensor(runtime: OnnxRuntime, options: IntegerTensorOptions): Tensor {
  return options.type === 'int64'
    ? new runtime.Tensor('int64', BigInt64Array.of(BigInt(options.value)), options.dims)
    : new runtime.Tensor('int32', Int32Array.of(options.value), options.dims);
}

function requireOutput(result: onnxRuntime.InferenceSession.OnnxValueMapType, name: string): Tensor {
  const output = result[name];
  if (!output) throw new Error(`The speech model returned no ${name}.`);

  return output;
}

async function createSessions(runtime: OnnxRuntime, report: (status: string) => void): Promise<SpeechSessions> {
  report('speech:read');
  const files = await readSpeechModelFiles();
  report('speech:encoder');
  const encoder = await runtime.InferenceSession.create(files.encoder, {
    executionProviders: ['webgpu'],
    externalData: [{ path: PARAKEET_SPEECH_MODEL.encoderDataName, data: files.encoderData }],
  });
  report('speech:decoder');
  const decoder = await runtime.InferenceSession.create(files.decoder, { executionProviders: ['wasm'] });
  return {
    runtime,
    encoder,
    decoder,
    vocabulary: parseSpeechVocabulary(files.vocabulary),
    targetType: integerInputType(decoder, DECODER_INPUT.target),
    lengthType: integerInputType(decoder, DECODER_INPUT.targetLength),
  };
}

async function encodeSpeech(sessions: SpeechSessions, samples: Float32Array): Promise<EncodedSpeech> {
  const { runtime } = sessions;
  const features = computeLogMelFeatures(samples);
  const result = await sessions.encoder.run({
    [ENCODER_INPUT.audio]: new runtime.Tensor('float32', features.values, [1, SPEECH_MEL_BINS, features.frames]),
    [ENCODER_INPUT.length]: new runtime.Tensor('int64', BigInt64Array.of(BigInt(features.frames)), [1]),
  });
  const output = requireOutput(result, ENCODER_OUTPUT.frames);
  const lengths = (await requireOutput(result, ENCODER_OUTPUT.length).getData()) as BigInt64Array;
  const dimensions = output.dims[ENCODER_DIMENSION_AXIS];
  const stride = output.dims[ENCODER_FRAME_AXIS];

  if (dimensions !== SPEECH_ENCODER_DIMENSIONS || stride === undefined) {
    throw new Error('The speech encoder returned an unexpected shape.');
  }

  const frames = (await output.getData(true)) as Float32Array;
  return { frames, frameCount: Math.min(stride, Number(lengths[0] ?? 0)), dimensions, stride };
}

/** One encoder frame as a [1, dimensions, 1] tensor. */
function createFrameTensor(runtime: OnnxRuntime, encoded: EncodedSpeech, frame: number): Tensor {
  const column = Float32Array.from(
    { length: encoded.dimensions },
    (_, dimension) => encoded.frames[dimension * encoded.stride + frame] ?? 0,
  );
  return new runtime.Tensor('float32', column, [1, encoded.dimensions, 1]);
}

function createInitialState(runtime: OnnxRuntime): DecoderState {
  const zeros = (): Tensor => new runtime.Tensor('float32', new Float32Array(STATE_SIZE), SPEECH_DECODER_STATE_SHAPE);
  return { first: zeros(), second: zeros() };
}

async function runDecoderStep(
  sessions: SpeechSessions,
  frame: Tensor,
  step: { lastToken: number; state: DecoderState },
): Promise<{ logits: Float32Array; state: DecoderState }> {
  const { runtime } = sessions;
  const target = createIntegerTensor(runtime, { type: sessions.targetType, value: step.lastToken, dims: [1, 1] });
  const targetLength = createIntegerTensor(runtime, { type: sessions.lengthType, value: 1, dims: [1] });
  const result = await sessions.decoder.run({
    [DECODER_INPUT.frame]: frame,
    [DECODER_INPUT.target]: target,
    [DECODER_INPUT.targetLength]: targetLength,
    [DECODER_INPUT.firstState]: step.state.first,
    [DECODER_INPUT.secondState]: step.state.second,
  });
  return {
    logits: (await requireOutput(result, DECODER_OUTPUT.logits).getData()) as Float32Array,
    state: {
      first: requireOutput(result, DECODER_OUTPUT.firstState),
      second: requireOutput(result, DECODER_OUTPUT.secondState),
    },
  };
}

async function decodeSpeech(sessions: SpeechSessions, encoded: EncodedSpeech): Promise<number[]> {
  return decodeTdtGreedy<DecoderState>({
    frames: encoded.frameCount,
    initialState: createInitialState(sessions.runtime),
    step: (frame, lastToken, state) =>
      runDecoderStep(sessions, createFrameTensor(sessions.runtime, encoded, frame), { lastToken, state }),
  });
}

async function transcribeSegment(sessions: SpeechSessions, samples: Float32Array): Promise<string> {
  const encoded = await encodeSpeech(sessions, samples);
  const tokens = await decodeSpeech(sessions, encoded);
  return formatSpeechTokens(sessions.vocabulary, tokens);
}

export async function createNativeSpeechTranscriber(
  wasmPaths: WasmPaths,
  onProgress?: (progress: NativeModelProgress) => void,
): Promise<NativeSpeechTranscriber> {
  const report = (status: string): void => onProgress?.({ status });
  const sessions = await createSessions(await loadRuntime(wasmPaths), report);
  report('speech:ready');
  return {
    async transcribe(samples: Float32Array): Promise<string> {
      const texts: string[] = [];

      for (const segment of splitSpeechSegments(samples)) {
        texts.push(await transcribeSegment(sessions, segment));
      }

      return texts.filter((text) => text !== '').join(' ');
    },
    async dispose(): Promise<void> {
      await Promise.allSettled([sessions.encoder.release(), sessions.decoder.release()]);
    },
  };
}
