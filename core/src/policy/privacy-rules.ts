import { toJournalDay } from '../shared/journal-day.ts';
import { MAX_QUOTED_TEXT_CHARS } from '../shared/text-limits.ts';
import { LEADING_HASH, PAGE_LINK_WRAPPER } from '../shared/text-patterns.ts';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const REGULAR_EXPRESSION_RULE = /^\/(.+)\/([a-z]*)$/;
const PAGE_LINK_RULE = /^\[\[(.+)\]\]$/;
const PROPERTY_RULE = /^([^\s:][^:]*?)\s*::\s*(.*)$/;
const EXPLICIT_RULE_KIND = /^(page|namespace|tag|journal|property):\S/;

/**
 * Pure privacy-rule grammar shared by the Companion and future plugin engine.
 * A rule carries its original source because it is also the human explanation
 * returned by the policy verdict; it never reads graph state or storage.
 */
export type Rule =
  | { kind: 'page'; title: string; source: string }
  | { kind: 'namespace'; prefix: string; source: string }
  | { kind: 'tag'; tag: string; source: string }
  | { kind: 'journal'; from: number | null; to: number | null; source: string }
  | { kind: 'property'; name: string; value: string | null; source: string }
  | { kind: 'regex'; re: RegExp; source: string };

export class RuleError extends Error {}

function journalDay(dateText: string, rule: string): number | null {
  if (dateText === '') return null;

  const dateMatch = ISO_DATE.exec(dateText);
  if (!dateMatch) throw new RuleError(`"${rule}": dates must look like 2026-01-31`);

  const [year, month, day] = dateMatch.slice(1).map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));

  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new RuleError(`"${rule}": ${dateText} is not a real date`);
  }

  return toJournalDay({ year, month, day });
}

/** Parses the explicit `page:`, `tag:`, and related rule syntax. */
export function parseRule(source: string): Rule {
  const colonIndex = source.indexOf(':');
  if (colonIndex <= 0) throw new RuleError(`"${source}": expected <type>:<value>, e.g. "tag:private"`);

  const kind = source.slice(0, colonIndex).trim().toLowerCase();
  const value = source.slice(colonIndex + 1).trim();
  if (value === '') throw new RuleError(`"${source}": the value after ":" is empty`);

  switch (kind) {
    case 'page':
      return { kind: 'page', title: value.toLowerCase(), source };
    case 'namespace':
      return { kind: 'namespace', prefix: value.toLowerCase(), source };
    case 'tag':
      return { kind: 'tag', tag: value.replace(LEADING_HASH, '').toLowerCase(), source };
    case 'journal':
      return parseJournalRule(value, source);
    case 'property':
      return parsePropertyRule(value, source);
    default:
      throw new RuleError(`"${source}": unknown rule type "${kind}" (use page, namespace, tag, journal or property)`);
  }
}

function parseJournalRule(value: string, source: string): Rule {
  const parts = value.split('..');
  if (parts.length !== 2) throw new RuleError(`"${source}": expected journal:<from>..<to>`);

  const [fromText, toText] = parts as [string, string];
  const from = journalDay(fromText.trim(), source);
  const to = journalDay(toText.trim(), source);
  if (from === null && to === null) throw new RuleError(`"${source}": give at least one date`);
  if (from !== null && to !== null && from > to) throw new RuleError(`"${source}": the range is backwards`);

  return { kind: 'journal', from, to, source };
}

function parsePropertyRule(text: string, source: string): Rule {
  const equalsIndex = text.indexOf('=');
  const hasValue = equalsIndex !== -1;
  const name = (hasValue ? text.slice(0, equalsIndex) : text).trim().toLowerCase();
  if (name === '') throw new RuleError(`"${source}": property name is empty`);
  if (!hasValue) return { kind: 'property', name, value: null, source };

  const value = text
    .slice(equalsIndex + 1)
    .trim()
    .toLowerCase();
  if (value === '') throw new RuleError(`"${source}": property value is empty (drop "=" to match any value)`);

  return { kind: 'property', name, value, source };
}

export function parseRules(sources: readonly string[]): Rule[] {
  return sources.map(parseRule);
}

const MAX_PILL = 200;

/**
 * Parses a privacy-list pill. The source text is retained for the settings UI
 * and policy verdict, while matching itself remains case-insensitive.
 */
export function parsePill(text: string): Rule {
  const source = text.trim();
  if (source === '') throw new RuleError('a rule is empty');

  if (source.length > MAX_PILL) {
    throw new RuleError(`"${source.slice(0, MAX_QUOTED_TEXT_CHARS)}…" is too long: ${MAX_PILL} characters at most`);
  }

  const regularExpression = REGULAR_EXPRESSION_RULE.exec(source);
  if (regularExpression) return parseRegularExpressionPill(source, regularExpression);

  const pageMatch = PAGE_LINK_RULE.exec(source);
  if (pageMatch) return { kind: 'page', title: (pageMatch[1] as string).trim().toLowerCase(), source };
  if (source.startsWith('#')) return parseTagPill(source);

  const propertyMatch = PROPERTY_RULE.exec(source);

  if (propertyMatch) {
    const [, name, value] = propertyMatch as unknown as [string, string, string];
    return { kind: 'property', name: name.toLowerCase(), value: value === '' ? null : value.toLowerCase(), source };
  }

  // No space after the colon and lower case, so a page called "Page: notes" stays a page.
  if (EXPLICIT_RULE_KIND.test(source)) return { ...parseRule(source), source };

  return { kind: 'page', title: source.toLowerCase(), source };
}

function parseRegularExpressionPill(source: string, match: RegExpExecArray): Rule {
  if (match[2] !== '' && match[2] !== 'i') throw new RuleError(`"${source}": the only flag it can have is i`);

  try {
    return { kind: 'regex', re: new RegExp(match[1] as string, 'i'), source };
  } catch (error) {
    throw new RuleError(`"${source}" isn't a valid regular expression: ${(error as Error).message.split(': ').at(-1)}`);
  }
}

function parseTagPill(source: string): Rule {
  const tag = source.slice(1).replace(PAGE_LINK_WRAPPER, '$1').trim().toLowerCase();
  if (tag === '') throw new RuleError(`"${source}": the tag's name is missing`);

  return { kind: 'tag', tag, source };
}
