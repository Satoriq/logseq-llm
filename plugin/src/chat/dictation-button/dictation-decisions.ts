import { DICTATION_CLASS, DICTATION_TEXT } from './dictation-button-constants.ts';
import type { DictationPhase } from './types.ts';
import { classNames } from '../../shared/dom/class-names.ts';

/** The draft after dictated text goes in at the caret, with one space between it and its neighbours. */
export type DictatedDraft = { value: string; caret: number };

export type DraftSelection = { value: string; start: number; end: number };

const WHITESPACE_AT_END = /\s$/u;
const WHITESPACE_AT_START = /^\s/u;

export function insertDictatedText(draft: DraftSelection, text: string): DictatedDraft {
  const before = draft.value.slice(0, draft.start);
  const after = draft.value.slice(draft.end);
  const leading = before === '' || WHITESPACE_AT_END.test(before) ? '' : ' ';
  const trailing = after === '' || WHITESPACE_AT_START.test(after) ? '' : ' ';
  const inserted = leading + text + trailing;
  return { value: before + inserted + after, caret: before.length + inserted.length };
}

/** Below this peak (−40 dBFS) a recording holds no speech: microphone noise only. */
const SILENCE_PEAK = 0.01;
const DECIBELS_PER_DECADE = 20;
const QUIETEST_DECIBELS = -120;

/** The loudest sample, in dB relative to full scale (0 dB), rounded; silence floors at −120 dB. */
export function peakDecibels(samples: Float32Array): number {
  const peak = samples.reduce((loudest, sample) => Math.max(loudest, Math.abs(sample)), 0);
  return peak > 0 ? Math.max(QUIETEST_DECIBELS, Math.round(DECIBELS_PER_DECADE * Math.log10(peak))) : QUIETEST_DECIBELS;
}

/** macOS hands an app it won't let record a stream of exact zeros, unlike a real (if quiet) microphone. */
export function isBlockedRecording(samples: Float32Array): boolean {
  return samples.every((sample) => sample === 0);
}

export function isSilentRecording(samples: Float32Array): boolean {
  return samples.every((sample) => Math.abs(sample) < SILENCE_PEAK);
}

/** DOMException names getUserMedia rejects with. */
const MICROPHONE_ERROR_TEXT: ReadonlyMap<string, string> = new Map([
  ['NotAllowedError', DICTATION_TEXT.microphoneRefused],
  ['SecurityError', DICTATION_TEXT.microphoneRefused],
  ['NotFoundError', DICTATION_TEXT.noMicrophone],
  ['OverconstrainedError', DICTATION_TEXT.noMicrophone],
]);

/** getUserMedia rejects with a DOMException whose name says why (possibly from Logseq's window, so no instanceof). */
export function microphoneErrorText(error: unknown): string {
  const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : undefined;
  return (typeof name === 'string' ? MICROPHONE_ERROR_TEXT.get(name) : undefined) ?? DICTATION_TEXT.microphoneFailed;
}

export function dictationButtonClassName(phase: DictationPhase): string {
  return classNames(DICTATION_CLASS.button, {
    [DICTATION_CLASS.recording]: phase === 'recording',
    [DICTATION_CLASS.working]: phase === 'starting' || phase === 'transcribing',
  });
}

/** The button accepts a click only to start from idle or to stop a recording. */
export function isDictationButtonEnabled(phase: DictationPhase): boolean {
  return phase === 'idle' || phase === 'recording';
}
