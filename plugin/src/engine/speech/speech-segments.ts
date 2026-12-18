import {
  MAX_SPEECH_SEGMENT_SECONDS,
  MIN_SPEECH_SAMPLES,
  SPEECH_CUT_SEARCH_SECONDS,
  SPEECH_CUT_WINDOW_SAMPLES,
  SPEECH_SAMPLE_RATE_HZ,
} from './speech-constants.ts';

/**
 * Long dictation is transcribed in pieces of at most MAX_SPEECH_SEGMENT_SECONDS,
 * because the encoder's memory grows with the square of its input. Each cut is
 * placed at the quietest short window near the end of a piece, so it lands in
 * a pause rather than inside a word. A tail too short to hold a word is dropped.
 */

const MAX_SEGMENT_SAMPLES = MAX_SPEECH_SEGMENT_SECONDS * SPEECH_SAMPLE_RATE_HZ;
const CUT_SEARCH_SAMPLES = SPEECH_CUT_SEARCH_SECONDS * SPEECH_SAMPLE_RATE_HZ;

function windowEnergy(samples: Float32Array, start: number): number {
  return samples.subarray(start, start + SPEECH_CUT_WINDOW_SAMPLES).reduce((energy, sample) => energy + sample ** 2, 0);
}

/** The middle of the quietest window in [from, to), searched window by window. */
export function findQuietestPoint(samples: Float32Array, from: number, to: number): number {
  let best = from;
  let bestEnergy = Number.POSITIVE_INFINITY;

  for (let start = from; start + SPEECH_CUT_WINDOW_SAMPLES <= to; start += SPEECH_CUT_WINDOW_SAMPLES) {
    const energy = windowEnergy(samples, start);

    if (energy < bestEnergy) {
      best = start;
      bestEnergy = energy;
    }
  }

  return best + Math.floor(SPEECH_CUT_WINDOW_SAMPLES / 2);
}

function nextCut(samples: Float32Array, start: number): number {
  const limit = start + MAX_SEGMENT_SAMPLES;
  if (limit >= samples.length) return samples.length;

  return findQuietestPoint(samples, limit - CUT_SEARCH_SAMPLES, limit);
}

export function splitSpeechSegments(samples: Float32Array): Float32Array[] {
  const segments: Float32Array[] = [];
  let start = 0;

  while (start < samples.length) {
    const end = nextCut(samples, start);
    if (end - start >= MIN_SPEECH_SAMPLES) segments.push(samples.subarray(start, end));

    start = end;
  }

  return segments;
}
