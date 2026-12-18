import { SPEECH_SAMPLE_RATE_HZ } from '../../engine/speech/speech-constants.ts';

/**
 * Turns a compressed recording into what the speech model hears: 16 kHz mono
 * float samples. decodeAudioData on a 16 kHz OfflineAudioContext decodes and
 * resamples in one step; several channels are averaged into one.
 */
export type DecodingWindow = Window & typeof globalThis;

/** The context needs a length; decoding doesn't use it. */
const PLACEHOLDER_FRAMES = 1;

/** Averages the channels into a new array (made in this realm, so the GPU worker client accepts it). */
export function mixToMono(channels: readonly ArrayLike<number>[], length: number): Float32Array {
  const count = Math.max(1, channels.length);
  return Float32Array.from({ length }, (_, index) => {
    const sum = channels.reduce((total, channel) => total + (channel[index] ?? 0), 0);
    return sum / count;
  });
}

export async function decodeRecordingToSpeechSamples(view: DecodingWindow, recording: Blob): Promise<Float32Array> {
  const context = new view.OfflineAudioContext(1, PLACEHOLDER_FRAMES, SPEECH_SAMPLE_RATE_HZ);
  const audio = await context.decodeAudioData(await recording.arrayBuffer());
  const channels = Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index));
  return mixToMono(channels, audio.length);
}
