import { isUuid } from '../shared/guards.ts';
import { ednString } from '../graph/edn-serialization.ts';
import { escapeRegularExpression } from '../shared/string-utils.ts';
import { ToolInputError } from './tool-contracts.ts';
import { CARRIAGE_RETURN_LINE_BREAK } from '../shared/text-patterns.ts';

const ANY_WHITESPACE = /\s/u;
const INLINE_TAG = /(?:^|\s)#(?:\[\[([^\]\n]+)\]\]|([^\s#[\]]+))/g;
const TRAILING_TAG_PUNCTUATION = /[.,;:!?)]+$/;
const TAB = /\t/g;
const TRAILING_WHITESPACE = /\s+$/;
const BULLET_LINE = /^\s*- /;
const TOP_LEVEL_BULLET_LINE = /^- /;
const PAGE_LINK = /(?<!#)\[\[([^\]\n]{1,200})\]\]/g;
const MARKDOWN_IMAGE = /!\[[^\]]*\]\([^)]*\)/;
const WEB_URL = /https?:\/\/[^\s)\]>]+/g;

export { quoteText } from '../shared/text-format.ts';

const DEFAULT_LINKED_TITLES = 20;
const MAX_WARNED_URLS = 3;

/** Browser-safe normalization and validation for proposed graph text. */
export const MAX_OUTLINE_CHARACTERS = 50_000;
const MAX_OUTLINE_BLOCKS = 200;

/** EDN vector of tag names for an adapter's update/remove tag operation. */
export function tagsEdn(names: readonly string[]): string {
  return `[${names.map(ednString).join(' ')}]`;
}

/** Formats a tag as ordinary tag syntax, preserving spaces through a page-link tag. */
export function formatTag(title: string): string {
  return ANY_WHITESPACE.test(title) ? `#[[${title}]]` : `#${title}`;
}

/** True if text carries the tag as #tag, #[[tag]] or [[tag]]. */
export function mentionsTag(text: string, tag: string): boolean {
  const escapedTag = escapeRegularExpression(tag);
  return new RegExp(`#${escapedTag}(?![\\w/-])|#?\\[\\[${escapedTag}\\]\\]`, 'i').test(text);
}

/** Tags written as #tag or #[[tag]]. A # inside a word or link is not a tag. */
export function tagsIn(text: string): string[] {
  return [...text.matchAll(INLINE_TAG)].map(
    (tagMatch) => tagMatch[1] ?? (tagMatch[2] as string).replace(TRAILING_TAG_PUNCTUATION, ''),
  );
}

/**
 * Accepts a Logseq outline (properties stay attached) or ordinary lines, which
 * become blocks. It validates a bounded proposal only; it never writes a graph.
 */
export function normalizeOutline(markdownInput: string): { markdown: string; blocks: number } {
  const normalizedText = markdownInput
    .replace(CARRIAGE_RETURN_LINE_BREAK, '\n')
    .replace(TAB, '  ')
    .replace(TRAILING_WHITESPACE, '');
  if (normalizedText.trim() === '') throw new ToolInputError('"markdown" is empty');

  if (normalizedText.length > MAX_OUTLINE_CHARACTERS) {
    throw new ToolInputError(`"markdown" is too long (max ${MAX_OUTLINE_CHARACTERS} characters)`);
  }

  const lines = normalizedText.split('\n');
  const isOutline = lines.some((line) => BULLET_LINE.test(line));
  const outlineLines = isOutline ? lines : lines.filter((line) => line.trim() !== '').map((line) => `- ${line.trim()}`);
  const blocks = outlineLines.filter((line) => BULLET_LINE.test(line)).length;
  if (blocks > MAX_OUTLINE_BLOCKS) throw new ToolInputError(`too many blocks (max ${MAX_OUTLINE_BLOCKS})`);

  if (isOutline && !TOP_LEVEL_BULLET_LINE.test(outlineLines.find((line) => line.trim() !== '') ?? '')) {
    throw new ToolInputError('the outline must start with a top-level "- " block');
  }

  return { markdown: outlineLines.join('\n'), blocks };
}

/**
 * Page titles linked as [[Title]] in proposed text, at most `limit`. Raw UUID
 * links and tags written as #[[Tag]] are left out: a tag is not a page link.
 */
export function linkedPageTitles(text: string, limit = DEFAULT_LINKED_TITLES): string[] {
  const titles = [...text.matchAll(PAGE_LINK)]
    .map((linkMatch) => (linkMatch[1] ?? '').trim())
    .filter((title) => title !== '' && !isUuid(title));
  return [...new Set(titles)].slice(0, limit);
}

/** Card warnings for what proposed text will load from the internet or link to. */
export function webLinkWarnings(text: string): string[] {
  const warnings: string[] = [];

  if (MARKDOWN_IMAGE.test(text)) {
    warnings.push('Contains an image link: Logseq will load it from the internet when you view the page.');
  }

  const urls = [...new Set(text.match(WEB_URL) ?? [])];

  if (urls.length > 0) {
    warnings.push(
      `Contains ${urls.length} web link(s): ${urls.slice(0, MAX_WARNED_URLS).join(', ')}${urls.length > MAX_WARNED_URLS ? ', …' : ''}`,
    );
  }

  return warnings;
}
