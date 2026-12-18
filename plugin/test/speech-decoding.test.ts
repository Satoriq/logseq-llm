import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MIN_SPEECH_SAMPLES,
  SPEECH_BLANK_TOKEN_ID,
  SPEECH_SAMPLE_RATE_HZ,
  SPEECH_VOCABULARY_SIZE,
} from '../src/engine/speech/speech-constants.ts';
import { splitSpeechSegments } from '../src/engine/speech/speech-segments.ts';
import { formatSpeechTokens, parseSpeechVocabulary } from '../src/engine/speech/speech-vocabulary.ts';
import { decodeTdtGreedy, framesToAdvance, readTdtDecision } from '../src/engine/speech/tdt-greedy-decoder.ts';

const DURATIONS = 5;

/** Joint-network scores whose best piece is `token` and best duration index is `duration`. */
function logits(token: number, duration: number): Float32Array {
  const values = new Float32Array(SPEECH_VOCABULARY_SIZE + DURATIONS);
  values[token] = 10;
  values[SPEECH_VOCABULARY_SIZE + duration] = 10;
  return values;
}

test('a decision reads the best piece and the best duration', () => {
  assert.deepEqual(readTdtDecision(logits(42, 3)), { token: 42, duration: 3 });
  assert.deepEqual(readTdtDecision(logits(SPEECH_BLANK_TOKEN_ID, 0)), { token: SPEECH_BLANK_TOKEN_ID, duration: 0 });
  assert.throws(() => readTdtDecision(new Float32Array(10)), /wrong size/u);
});

test('frames advance by the duration; a blank or a full frame advances at least one', () => {
  assert.equal(framesToAdvance({ token: 7, duration: 2 }, 1), 2);
  assert.equal(framesToAdvance({ token: 7, duration: 0 }, 1), 0);
  assert.equal(framesToAdvance({ token: SPEECH_BLANK_TOKEN_ID, duration: 0 }, 0), 1);
  assert.equal(framesToAdvance({ token: 7, duration: 0 }, 10), 1);
});

test('greedy decoding keeps pieces, skips blanks, and feeds back only emitted pieces and states', async () => {
  // Frame 0: piece 5 (stay), piece 6 (move 2). Frame 2: blank (move 1). Frame 3: piece 9 (move 1).
  const script = [logits(5, 0), logits(6, 2), logits(SPEECH_BLANK_TOKEN_ID, 0), logits(9, 1)];
  const calls: { frame: number; lastToken: number; state: number }[] = [];
  const tokens = await decodeTdtGreedy<number>({
    frames: 4,
    initialState: 0,
    step: async (frame, lastToken, state) => {
      calls.push({ frame, lastToken, state });
      return { logits: script[calls.length - 1]!, state: calls.length };
    },
  });
  assert.deepEqual(tokens, [5, 6, 9]);
  assert.deepEqual(calls, [
    { frame: 0, lastToken: SPEECH_BLANK_TOKEN_ID, state: 0 },
    { frame: 0, lastToken: 5, state: 1 },
    { frame: 2, lastToken: 6, state: 2 },
    // The blank on frame 2 did not advance the state or the last piece.
    { frame: 3, lastToken: 6, state: 2 },
  ]);
});

test('greedy decoding stops when aborted', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    decodeTdtGreedy({
      frames: 3,
      initialState: null,
      signal: controller.signal,
      step: async () => ({ logits: logits(SPEECH_BLANK_TOKEN_ID, 1), state: null }),
    }),
  );
});

function vocabularyText(pieces: Record<number, string>): string {
  const lines = Array.from({ length: SPEECH_VOCABULARY_SIZE }, (_, id) => `${pieces[id] ?? `p${id}`} ${id}`);
  return `${lines.join('\n')}\n`;
}

test('the vocabulary file is read in id order and refused when it is not', () => {
  const vocabulary = parseSpeechVocabulary(vocabularyText({ 0: '<unk>', 8192: '<blk>' }));
  assert.equal(vocabulary.length, SPEECH_VOCABULARY_SIZE);
  assert.equal(vocabulary[8192], '<blk>');
  assert.throws(() => parseSpeechVocabulary('a 0\nb 2\n'), /size/u);
  assert.throws(() => parseSpeechVocabulary(vocabularyText({}).replace('p3 3', 'p3 4')), /out of order/u);
});

test('word pieces join into text; byte pieces form UTF-8; control tokens vanish', () => {
  const vocabulary = parseSpeechVocabulary(
    vocabularyText({
      1: '<|nospeech|>',
      10: '▁При',
      11: 'віт',
      12: ',',
      13: '▁world',
      14: '<0xF0>',
      15: '<0x9F>',
      16: '<0x91>',
      17: '<0x8B>',
      8192: '<blk>',
    }),
  );
  assert.equal(formatSpeechTokens(vocabulary, [10, 11, 12, 1, 13, 14, 15, 16, 17, 8192]), 'Привіт, world👋');
  assert.equal(formatSpeechTokens(vocabulary, []), '');
});

test('short dictation is one piece; long dictation is cut in a pause', () => {
  const short = new Float32Array(SPEECH_SAMPLE_RATE_HZ * 5).fill(0.1);
  assert.equal(splitSpeechSegments(short).length, 1);
  const long = new Float32Array(SPEECH_SAMPLE_RATE_HZ * 40).fill(0.1);
  const pause = SPEECH_SAMPLE_RATE_HZ * 27;
  long.fill(0, pause, pause + SPEECH_SAMPLE_RATE_HZ / 10);
  const pieces = splitSpeechSegments(long);
  assert.equal(pieces.length, 2);
  assert.ok(Math.abs(pieces[0]!.length - pause) < SPEECH_SAMPLE_RATE_HZ / 10, `cut at ${pieces[0]!.length}`);
  assert.equal(pieces[0]!.length + pieces[1]!.length, long.length);
});

test('a tail too short to hold a word is dropped', () => {
  const samples = new Float32Array(SPEECH_SAMPLE_RATE_HZ * 30 + MIN_SPEECH_SAMPLES - 1).fill(0.1);
  const pieces = splitSpeechSegments(samples);
  assert.ok(pieces.every((piece) => piece.length >= MIN_SPEECH_SAMPLES));
});
