import { ednString } from '../graph/edn-serialization.ts';
import { escapeRegularExpression } from '../shared/string-utils.ts';
import { ToolInputError } from './tool-contracts.ts';

/** Browser-safe normalization and validation for proposed graph text. */
export const MAX_OUTLINE_CHARACTERS = 50_000;
const MAX_OUTLINE_BLOCKS = 200;

/** EDN vector of tag names for an adapter's update/remove tag operation. */
export function tagsEdn(names: readonly string[]): string {
  return `[${names.map(ednString).join(' ')}]`;
}

/** True if text carries the tag as #tag, #[[tag]] or [[tag]]. */
export function mentionsTag(text: string, tag: string): boolean {
  const escapedTag = escapeRegularExpression(tag);
  return new RegExp(`#${escapedTag}(?![\\w/-])|#?\\[\\[${escapedTag}\\]\\]`, 'i').test(text);
}

/** Tags written as #tag or #[[tag]]. A # inside a word or link is not a tag. */
export function tagsIn(text: string): string[] {
  return [...text.matchAll(/(?:^|\s)#(?:\[\[([^\]\n]+)\]\]|([^\s#[\]]+))/g)].map((tagMatch) => (tagMatch[1] ?? (tagMatch[2] as string).replace(/[.,;:!?)]+$/, '')));
}

/** Compact user-facing text quoted for a preview card or tool result. */
export function quoteText(text: string, maximumLength = 60): string {
  const compactText = text.replace(/\s+/g, ' ').trim();
  return `"${compactText.length > maximumLength ? `${compactText.slice(0, maximumLength)}…` : compactText}"`;
}

/**
 * Accepts a Logseq outline (properties stay attached) or ordinary lines, which
 * become blocks. It validates a bounded proposal only; it never writes a graph.
 */
export function normalizeOutline(markdownInput: string): { markdown: string; blocks: number } {
  const normalizedText = markdownInput.replace(/\r\n?/g, '\n').replace(/\t/g, '  ').replace(/\s+$/, '');
  if (normalizedText.trim() === '') throw new ToolInputError('"markdown" is empty');
  if (normalizedText.length > MAX_OUTLINE_CHARACTERS) throw new ToolInputError(`"markdown" is too long (max ${MAX_OUTLINE_CHARACTERS} characters)`);
  const lines = normalizedText.split('\n');
  const isOutline = lines.some((line) => /^\s*- /.test(line));
  const outlineLines = isOutline ? lines : lines.filter((line) => line.trim() !== '').map((line) => `- ${line.trim()}`);
  const blocks = outlineLines.filter((line) => /^\s*- /.test(line)).length;
  if (blocks > MAX_OUTLINE_BLOCKS) throw new ToolInputError(`too many blocks (max ${MAX_OUTLINE_BLOCKS})`);
  if (isOutline && !/^- /.test(outlineLines.find((line) => line.trim() !== '') ?? '')) throw new ToolInputError('the outline must start with a top-level "- " block');
  return { markdown: outlineLines.join('\n'), blocks };
}

const UUID_TEXT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Page titles linked as [[Title]] in proposed text, at most `limit`. Raw UUID
 * links and tags written as #[[Tag]] are left out: a tag is not a page link.
 */
export function linkedPageTitles(text: string, limit = 20): string[] {
  const titles = [...text.matchAll(/(?<!#)\[\[([^\]\n]{1,200})\]\]/g)].map((linkMatch) => (linkMatch[1] ?? '').trim()).filter((title) => title !== '' && !UUID_TEXT.test(title));
  return [...new Set(titles)].slice(0, limit);
}

/** Card warnings for what proposed text will load from the internet or link to. */
export function webLinkWarnings(text: string): string[] {
  const warnings: string[] = [];
  if (/!\[[^\]]*\]\([^)]*\)/.test(text)) warnings.push('Contains an image link: Logseq will load it from the internet when you view the page.');
  const urls = [...new Set(text.match(/https?:\/\/[^\s)\]>]+/g) ?? [])];
  if (urls.length > 0) warnings.push(`Contains ${urls.length} web link(s): ${urls.slice(0, 3).join(', ')}${urls.length > 3 ? ', …' : ''}`);
  return warnings;
}
