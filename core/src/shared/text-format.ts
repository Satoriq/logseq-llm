import { WHITESPACE_RUN } from './text-patterns.ts';

const DEFAULT_QUOTE_MAXIMUM_LENGTH = 60;

/** Shortens text at the requested prefix length, marking omitted content with an ellipsis. */
export function truncate(text: string, maximumLength: number): string {
  return text.length <= maximumLength ? text : `${text.slice(0, maximumLength)}…`;
}

/** Text for a label from an unchecked value; anything that isn't a plain value shows as nothing. */
export function displayText(value: unknown): string {
  if (typeof value === 'string') return value;

  return typeof value === 'number' || typeof value === 'boolean' ? String(value) : '';
}

/** Compacts and quotes user-facing text for preview cards and tool results. */
export function quoteText(text: string, maximumLength = DEFAULT_QUOTE_MAXIMUM_LENGTH): string {
  const compactText = text.replace(WHITESPACE_RUN, ' ').trim();
  return `"${truncate(compactText, maximumLength)}"`;
}

/** Returns a count-aware noun, with an optional explicit plural for irregular words. */
export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return count === 1 ? singular : pluralForm;
}

const HUNDRED = 100;
const TENTHS_PER_UNIT = 10;

/** 12340 → "12.3k". */
export function formatThousands(count: number): string {
  return `${Math.round(count / HUNDRED) / TENTHS_PER_UNIT}k`;
}
