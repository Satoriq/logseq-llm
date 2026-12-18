/**
 * The Slaney-style mel filter bank that librosa.filters.mel builds by default
 * (and NeMo's preprocessor uses): triangular filters evenly spaced on the
 * Slaney mel scale, each scaled so its area is constant.
 */

/** Below this frequency the Slaney scale is linear: 3 mels per 200 Hz. */
const LINEAR_LIMIT_HZ = 1000;
const LINEAR_SPAN_HZ = 200;
const LINEAR_SPAN_MELS = 3;
const HZ_PER_MEL = LINEAR_SPAN_HZ / LINEAR_SPAN_MELS;
const LINEAR_LIMIT_MEL = LINEAR_LIMIT_HZ / HZ_PER_MEL;
/** Above 1 kHz the scale is logarithmic: 27 mels per factor of 6.4. */
const LOG_SPAN_RATIO = 6.4;
const LOG_SPAN_MELS = 27;
const LOG_STEP = Math.log(LOG_SPAN_RATIO) / LOG_SPAN_MELS;
/** Slaney normalization divides 2 by a filter's width in hertz. */
const SLANEY_AREA = 2;

export function hertzToMel(hertz: number): number {
  if (hertz < LINEAR_LIMIT_HZ) return hertz / HZ_PER_MEL;

  return LINEAR_LIMIT_MEL + Math.log(hertz / LINEAR_LIMIT_HZ) / LOG_STEP;
}

export function melToHertz(mel: number): number {
  if (mel < LINEAR_LIMIT_MEL) return mel * HZ_PER_MEL;

  return LINEAR_LIMIT_HZ * Math.exp(LOG_STEP * (mel - LINEAR_LIMIT_MEL));
}

/** One filter: weights for FFT bins `first` … `first + weights.length - 1`; all others are zero. */
export type MelFilter = { first: number; weights: Float32Array };

export type MelFilterBankOptions = {
  sampleRateHz: number;
  fftSize: number;
  melBins: number;
};

/** A filter's corners in hertz: it rises from `low` to `centre` and falls to `high`. */
type Triangle = { low: number; centre: number; high: number };

function filterEdgesHz(options: MelFilterBankOptions): number[] {
  const top = hertzToMel(options.sampleRateHz / 2);
  const count = options.melBins + 2;
  return Array.from({ length: count }, (_, index) => melToHertz((top * index) / (count - 1)));
}

function binFrequencies(options: MelFilterBankOptions): number[] {
  return Array.from({ length: options.fftSize / 2 + 1 }, (_, bin) => (bin * options.sampleRateHz) / options.fftSize);
}

function triangleWeight(frequency: number, triangle: Triangle): number {
  const rising = (frequency - triangle.low) / (triangle.centre - triangle.low);
  const falling = (triangle.high - frequency) / (triangle.high - triangle.centre);
  return Math.max(0, Math.min(rising, falling));
}

function createFilter(frequencies: readonly number[], triangle: Triangle): MelFilter {
  const scale = SLANEY_AREA / (triangle.high - triangle.low);
  const dense = frequencies.map((frequency) => triangleWeight(frequency, triangle) * scale);
  const used = dense.flatMap((weight, bin) => (weight > 0 ? [bin] : []));
  const first = used[0] ?? 0;
  const last = used.at(-1) ?? first - 1;
  return { first, weights: Float32Array.from(dense.slice(first, last + 1)) };
}

export function createMelFilterBank(options: MelFilterBankOptions): readonly MelFilter[] {
  const edges = filterEdgesHz(options);
  const frequencies = binFrequencies(options);
  return Array.from({ length: options.melBins }, (_, index) =>
    createFilter(frequencies, {
      low: edges[index] ?? 0,
      centre: edges[index + 1] ?? 0,
      high: edges[index + 2] ?? 0,
    }),
  );
}
