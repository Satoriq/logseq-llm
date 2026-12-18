import { FourierTransform } from './fast-fourier-transform.ts';
import { createMelFilterBank } from './mel-filter-bank.ts';
import type { MelFilter } from './mel-filter-bank.ts';
import {
  SPEECH_FFT_SIZE,
  SPEECH_HOP_SIZE,
  SPEECH_LOG_GUARD,
  SPEECH_MEL_BINS,
  SPEECH_NORMALIZE_EPSILON,
  SPEECH_PREEMPHASIS,
  SPEECH_SAMPLE_RATE_HZ,
  SPEECH_WINDOW_SIZE,
} from './speech-constants.ts';

/**
 * The encoder's input, computed exactly as NeMo's AudioToMelSpectrogramPreprocessor
 * does at inference: pre-emphasis, a centred STFT with zero padding and a symmetric
 * 400-sample Hann window inside each 512-point frame, the power spectrum through a
 * Slaney mel filter bank, log(x + 2^-24), and per-feature normalization with the
 * unbiased standard deviation. Values are laid out [bin][frame], ready for a
 * [1, 128, frames] tensor.
 */
export type LogMelFeatures = { values: Float32Array; frames: number };

type FeatureTools = { fourier: FourierTransform; window: Float64Array; filters: readonly MelFilter[] };

let tools: FeatureTools | null = null;

/** A symmetric Hann window of SPEECH_WINDOW_SIZE, centred in an FFT-sized frame of zeros. */
function createCentredWindow(): Float64Array {
  const offset = (SPEECH_FFT_SIZE - SPEECH_WINDOW_SIZE) / 2;
  return Float64Array.from({ length: SPEECH_FFT_SIZE }, (_, position) => {
    const index = position - offset;
    if (index < 0 || index >= SPEECH_WINDOW_SIZE) return 0;

    return (1 - Math.cos((2 * Math.PI * index) / (SPEECH_WINDOW_SIZE - 1))) / 2;
  });
}

function getFeatureTools(): FeatureTools {
  tools ??= {
    fourier: new FourierTransform(SPEECH_FFT_SIZE),
    window: createCentredWindow(),
    filters: createMelFilterBank({
      sampleRateHz: SPEECH_SAMPLE_RATE_HZ,
      fftSize: SPEECH_FFT_SIZE,
      melBins: SPEECH_MEL_BINS,
    }),
  };
  return tools;
}

export function countFeatureFrames(sampleCount: number): number {
  return Math.floor(sampleCount / SPEECH_HOP_SIZE) + 1;
}

/** Pre-emphasis, with FFT/2 zeros on each side for the centred STFT. */
function createPaddedSignal(samples: Float32Array): Float64Array {
  const padding = SPEECH_FFT_SIZE / 2;
  return Float64Array.from({ length: samples.length + 2 * padding }, (_, position) => {
    const index = position - padding;
    if (index < 0 || index >= samples.length) return 0;

    const previous = index === 0 ? 0 : SPEECH_PREEMPHASIS * (samples[index - 1] ?? 0);
    return (samples[index] ?? 0) - previous;
  });
}

function framePowerSpectrum(featureTools: FeatureTools, signal: Float64Array, start: number): Float64Array {
  const windowed = featureTools.window.map((weight, index) => weight * (signal[start + index] ?? 0));
  featureTools.fourier.transform(windowed);
  return featureTools.fourier.power();
}

function logMel(filter: MelFilter, power: Float64Array): number {
  let energy = 0;
  filter.weights.forEach((weight, index) => {
    energy += weight * (power[filter.first + index] ?? 0);
  });
  return Math.log(energy + SPEECH_LOG_GUARD);
}

/** One bin's frames, shifted to mean 0 and divided by their unbiased standard deviation (+ epsilon). */
function normalizeRow(row: Float32Array): Float32Array {
  const mean = row.reduce((sum, value) => sum + value, 0) / row.length;
  const squares = row.reduce((sum, value) => sum + (value - mean) ** 2, 0);
  const deviation = Math.sqrt(squares / (row.length - 1)) + SPEECH_NORMALIZE_EPSILON;
  return row.map((value) => (value - mean) / deviation);
}

function logMelRows(samples: Float32Array, frames: number): Float32Array[] {
  const featureTools = getFeatureTools();
  const signal = createPaddedSignal(samples);
  const rows = featureTools.filters.map(() => new Float32Array(frames));

  for (let frame = 0; frame < frames; frame += 1) {
    const power = framePowerSpectrum(featureTools, signal, frame * SPEECH_HOP_SIZE);
    featureTools.filters.forEach((filter, bin) => {
      const row = rows[bin];
      if (row) row[frame] = logMel(filter, power);
    });
  }

  return rows;
}

export function computeLogMelFeatures(samples: Float32Array): LogMelFeatures {
  const frames = countFeatureFrames(samples.length);
  if (frames < 2) throw new Error('The recording is too short to transcribe.');

  const values = new Float32Array(SPEECH_MEL_BINS * frames);
  logMelRows(samples, frames).forEach((row, bin) => values.set(normalizeRow(row), bin * frames));
  return { values, frames };
}
