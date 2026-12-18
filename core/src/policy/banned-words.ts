import { escapeRegularExpression } from '../shared/string-utils.ts';
import { WHITESPACE_RUN } from '../shared/text-patterns.ts';

const LINE_BREAK_OR_NULL = /[\0\r\n]/;
const BULLET_PREFIX = /^- /;
const SOURCE_NUMBER_PREFIX = /^\[\d+\] /;
const TRAILING_BLOCK_ID = /\s*\[id:[0-9a-f-]+\]$/i;

/** One entry of the user's global banned-words list, compiled for matching. */
export type BannedTerm = {
  /** Exactly what the user typed, shown back on review cards. */
  source: string;
  pattern: RegExp;
};

/**
 * A reviewable piece of text that is about to reach a model: one rendered block
 * (a bullet with its property/timestamp lines), one retrieved source, or one line.
 */
export type TextUnit = {
  kind: 'bullet' | 'source' | 'line';
  /** The bullet indentation, so a removed block keeps the outline readable. */
  indent: string;
  lines: string[];
};

export const MAX_BANNED_WORDS = 100;
export const MAX_BANNED_WORD_LENGTH = 160;

/** What a denied text unit becomes. It doesn't tell the model why, so it gives no hint of the banned-words list. */
export const REMOVED_MARK = '[removed]';

export class BannedWordError extends Error {}

/** Letters and digits in any script, so Ukrainian words have real word boundaries too. */
const WORD_CHARACTER = '[\\p{L}\\p{N}_]';
const REGULAR_EXPRESSION_ENTRY = /^\/(.+)\/(i?)$/;
const SOURCE_HEADER = /^\[(\d+)\] /;
const BULLET = /^(\s*)- /;
const WRAPPER_TAG = /^<\/?[a-z_]+>$/;

/**
 * A plain entry is a whole word or phrase in any letter case ("bank" does not
 * match "bankruptcy"); `/regex/` matches anywhere and is always insensitive.
 */
export function parseBannedTerm(raw: string): BannedTerm {
  const source = raw.trim();

  if (source === '' || source.length > MAX_BANNED_WORD_LENGTH || LINE_BREAK_OR_NULL.test(source)) {
    throw new BannedWordError(`each banned word must be 1 to ${MAX_BANNED_WORD_LENGTH} characters on one line`);
  }

  const regularExpression = REGULAR_EXPRESSION_ENTRY.exec(source);

  if (regularExpression) {
    const body = regularExpression[1] as string;

    // Unicode mode first so \p{L} works; a legacy pattern still gets an i-only retry.
    for (const flags of ['iu', 'i']) {
      try {
        return { source, pattern: new RegExp(body, flags) };
      } catch {
        // The error below names the entry if neither flag set compiles.
      }
    }

    throw new BannedWordError(`"${source}" isn't a valid regular expression`);
  }

  const phrase = source.split(WHITESPACE_RUN).map(escapeRegularExpression).join('\\s+');
  return { source, pattern: new RegExp(`(?<!${WORD_CHARACTER})${phrase}(?!${WORD_CHARACTER})`, 'iu') };
}

/** Validates and de-duplicates the list exactly as the user saves it. */
export function cleanBannedWords(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    throw new BannedWordError('"bannedWords" must be a list of words, phrases or /regex/ entries');
  }

  if (raw.length > MAX_BANNED_WORDS) {
    throw new BannedWordError(`"bannedWords" has too many entries (${MAX_BANNED_WORDS} at most)`);
  }

  const words: string[] = [];

  for (const entry of raw) {
    if (typeof entry !== 'string') throw new BannedWordError('every banned word must be text');

    const term = parseBannedTerm(entry);
    if (!words.some((word) => word.toLocaleLowerCase() === term.source.toLocaleLowerCase())) words.push(term.source);
  }

  return words;
}

/** A hand-edited damaged entry is skipped rather than switching the whole check off. */
export function compileBannedTerms(words: readonly string[]): BannedTerm[] {
  const terms: BannedTerm[] = [];

  for (const word of words) {
    try {
      terms.push(parseBannedTerm(word));
    } catch {
      // Saved lists are validated; this is a defensive parse for legacy/corrupt state.
    }
  }

  return terms;
}

export function matchedTerms(text: string, terms: readonly BannedTerm[]): string[] {
  return terms.filter((term) => term.pattern.test(text)).map((term) => term.source);
}

function leadingSpaces(line: string): number {
  return line.length - line.trimStart().length;
}

/** A new source or bullet unit, if this line is the first line of one. */
function startUnit(line: string): TextUnit | null {
  if (SOURCE_HEADER.test(line)) return { kind: 'source', indent: '', lines: [line] };

  const bullet = BULLET.exec(line);
  return bullet ? { kind: 'bullet', indent: bullet[1] as string, lines: [line] } : null;
}

function continuesUnit(unit: TextUnit, line: string): boolean {
  if (unit.kind === 'source') return !WRAPPER_TAG.test(line.trim());

  return unit.kind === 'bullet' && line.trim() !== '' && leadingSpaces(line) > unit.indent.length;
}

/** Splits model-bound text into privacy-reviewable rendered blocks/sources/lines. */
export function splitTextUnits(text: string): TextUnit[] {
  const units: TextUnit[] = [];

  for (const line of text.split('\n')) {
    const started = startUnit(line);
    const current = units.at(-1);
    if (!started && current && continuesUnit(current, line)) current.lines.push(line);
    else units.push(started ?? { kind: 'line', indent: '', lines: [line] });
  }

  return units;
}

/** The RAG source number of a `[n] label` unit, if it is one. */
export function sourceNumber(unit: TextUnit): number | null {
  if (unit.kind !== 'source') return null;

  const match = SOURCE_HEADER.exec(unit.lines[0] ?? '');
  return match ? Number(match[1]) : null;
}

/** The same text can render with IDs/source labels; this creates one review key. */
export function unitKey(unit: TextUnit): string {
  return unit.lines
    .map((line) =>
      line.trim().replace(BULLET_PREFIX, '').replace(SOURCE_NUMBER_PREFIX, '').replace(TRAILING_BLOCK_ID, ''),
    )
    .filter((line) => line !== '')
    .join('\n')
    .replace(WHITESPACE_RUN, ' ');
}

function removedUnitLine(unit: TextUnit): string {
  if (unit.kind === 'bullet') return `${unit.indent}- ${REMOVED_MARK}`;

  const number = sourceNumber(unit);
  return number === null ? REMOVED_MARK : `[${number}] ${REMOVED_MARK}`;
}

/** Replaces a denied unit while keeping its outline/source position and trailing blanks. */
export function removedUnit(unit: TextUnit): TextUnit {
  const trailingBlankLines = [];

  for (let index = unit.lines.length - 1; index > 0 && (unit.lines[index] as string).trim() === ''; index -= 1) {
    trailingBlankLines.push('');
  }

  return { ...unit, lines: [removedUnitLine(unit), ...trailingBlankLines] };
}

export function joinTextUnits(units: readonly TextUnit[]): string {
  return units.flatMap((unit) => unit.lines).join('\n');
}
