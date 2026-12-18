import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FourierTransform } from '../src/engine/speech/fast-fourier-transform.ts';
import { countFeatureFrames, computeLogMelFeatures } from '../src/engine/speech/log-mel-features.ts';
import { createMelFilterBank, hertzToMel, melToHertz } from '../src/engine/speech/mel-filter-bank.ts';
import { SPEECH_MEL_BINS, SPEECH_SAMPLE_RATE_HZ } from '../src/engine/speech/speech-constants.ts';

function naiveDft(input: readonly number[]): { real: number[]; imaginary: number[] } {
  const size = input.length;
  const real: number[] = [];
  const imaginary: number[] = [];
  for (let bin = 0; bin < size; bin += 1) {
    let re = 0;
    let im = 0;
    for (let index = 0; index < size; index += 1) {
      const angle = (-2 * Math.PI * bin * index) / size;
      re += input[index]! * Math.cos(angle);
      im += input[index]! * Math.sin(angle);
    }
    real.push(re);
    imaginary.push(im);
  }
  return { real, imaginary };
}

test('the FFT matches a direct DFT', () => {
  const input = Array.from({ length: 64 }, (_, index) => Math.sin(index * 0.37) + 0.25 * Math.cos(index * 1.9));
  const fourier = new FourierTransform(input.length);
  fourier.transform(input);
  const { real, imaginary } = fourier;
  const expected = naiveDft(input);
  for (let bin = 0; bin < input.length; bin += 1) {
    assert.ok(Math.abs(real[bin]! - expected.real[bin]!) < 1e-9, `real part of bin ${bin}`);
    assert.ok(Math.abs(imaginary[bin]! - expected.imaginary[bin]!) < 1e-9, `imaginary part of bin ${bin}`);
  }
});

test('the FFT refuses sizes that are not powers of two', () => {
  assert.throws(() => new FourierTransform(400));
});

test('the Slaney mel scale is linear below 1 kHz and round-trips above it', () => {
  assert.ok(Math.abs(hertzToMel(500) - 7.5) < 1e-12);
  assert.ok(Math.abs(hertzToMel(1000) - 15) < 1e-12);
  for (const hertz of [0, 300, 999, 1000, 2500, 8000]) {
    assert.ok(Math.abs(melToHertz(hertzToMel(hertz)) - hertz) < 1e-6);
  }
});

test('the filter bank has 128 Slaney-normalized triangles covering 0-8 kHz', () => {
  const filters = createMelFilterBank({ sampleRateHz: SPEECH_SAMPLE_RATE_HZ, fftSize: 512, melBins: 128 });
  assert.equal(filters.length, 128);
  const binHz = SPEECH_SAMPLE_RATE_HZ / 512;
  for (const filter of filters) {
    assert.ok(filter.weights.every((weight) => weight >= 0));
    assert.ok(filter.first + filter.weights.length <= 257);
  }
  // A wide triangle's area is 1 (2 / width × width / 2); its bins sample it 31.25 Hz apart.
  const wide = filters.at(-1)!;
  const area = wide.weights.reduce((sum, weight) => sum + weight, 0) * binHz;
  assert.ok(Math.abs(area - 1) < 0.05, `area ${area}`);
  // Centres rise with the filter index.
  const peaks = filters.map((filter) => filter.first + filter.weights.indexOf(Math.max(...filter.weights)));
  for (let index = 1; index < peaks.length; index += 1) assert.ok(peaks[index]! >= peaks[index - 1]!);
});

test('features have one frame per 10 ms plus one, and each bin is normalized', () => {
  const samples = Float32Array.from(
    { length: SPEECH_SAMPLE_RATE_HZ },
    (_, index) => Math.sin((2 * Math.PI * 440 * index) / SPEECH_SAMPLE_RATE_HZ) * (0.2 + 0.1 * Math.sin(index / 900)),
  );
  const features = computeLogMelFeatures(samples);
  assert.equal(features.frames, countFeatureFrames(samples.length));
  assert.equal(features.frames, 101);
  assert.equal(features.values.length, SPEECH_MEL_BINS * features.frames);
  assert.ok(features.values.every((value) => Number.isFinite(value)));
  const row = features.values.subarray(10 * features.frames, 11 * features.frames);
  const mean = row.reduce((sum, value) => sum + value, 0) / row.length;
  const variance = row.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (row.length - 1);
  assert.ok(Math.abs(mean) < 1e-4, `mean ${mean}`);
  assert.ok(Math.abs(Math.sqrt(variance) - 1) < 1e-3, `deviation ${Math.sqrt(variance)}`);
});

test('a recording shorter than two frames is refused', () => {
  assert.throws(() => computeLogMelFeatures(new Float32Array(100)), /too short/u);
});
