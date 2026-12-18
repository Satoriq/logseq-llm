import { SPEECH_VOCABULARY_SIZE } from './speech-constants.ts';
import { WHITESPACE_RUN } from '../../../../core/src/shared/text-patterns.ts';

const TRAILING_CARRIAGE_RETURN = /\r$/u;

/**
 * The model's vocab.txt: one SentencePiece piece and its id per line, ids 0 …
 * 8192 in order (8192 is the blank). `▁` starts a new word; `<0xNN>` is one raw
 * byte; other `<…>` entries are control tokens that never become text.
 */
export type SpeechVocabulary = readonly string[];

const WORD_START = '▁';
const BYTE_PIECE = /^<0x([0-9A-Fa-f]{2})>$/u;
const CONTROL_PIECE = /^<[^>]*>$/u;
const LINE = /^(.+) (\d+)$/u;
const HEXADECIMAL = 16;

export function parseSpeechVocabulary(text: string): SpeechVocabulary {
  const pieces = text
    .split('\n')
    .map((line) => line.replace(TRAILING_CARRIAGE_RETURN, ''))
    .filter((line) => line !== '');
  if (pieces.length !== SPEECH_VOCABULARY_SIZE) throw new Error('The speech vocabulary has the wrong size.');

  return pieces.map((line, index) => {
    const match = LINE.exec(line);
    const [, piece, id] = match ?? [];
    if (piece === undefined || Number(id) !== index) throw new Error('The speech vocabulary is out of order.');

    return piece;
  });
}

function pieceBytes(piece: string, encoder: TextEncoder): readonly number[] {
  const hex = BYTE_PIECE.exec(piece)?.[1];
  if (hex !== undefined) return [Number.parseInt(hex, HEXADECIMAL)];
  if (CONTROL_PIECE.test(piece)) return [];

  return [...encoder.encode(piece.replaceAll(WORD_START, ' '))];
}

/** Joins word pieces into text; byte pieces combine into UTF-8 characters. */
export function formatSpeechTokens(vocabulary: SpeechVocabulary, tokens: readonly number[]): string {
  const encoder = new TextEncoder();
  const bytes = tokens.flatMap((token) => {
    const piece = vocabulary[token];
    return piece === undefined ? [] : pieceBytes(piece, encoder);
  });
  return new TextDecoder().decode(Uint8Array.from(bytes)).replace(WHITESPACE_RUN, ' ').trim();
}
