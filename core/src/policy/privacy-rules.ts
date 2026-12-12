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
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateText);
  if (!dateMatch) throw new RuleError(`"${rule}": dates must look like 2026-01-31`);
  const [year, month, day] = [Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new RuleError(`"${rule}": ${dateText} is not a real date`);
  }
  return year * 10000 + month * 100 + day;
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
      return { kind: 'tag', tag: value.replace(/^#/, '').toLowerCase(), source };
    case 'journal': {
      const parts = value.split('..');
      if (parts.length !== 2) throw new RuleError(`"${source}": expected journal:<from>..<to>`);
      const from = journalDay(parts[0]?.trim() ?? '', source);
      const to = journalDay(parts[1]?.trim() ?? '', source);
      if (from === null && to === null) throw new RuleError(`"${source}": give at least one date`);
      if (from !== null && to !== null && from > to) throw new RuleError(`"${source}": the range is backwards`);
      return { kind: 'journal', from, to, source };
    }
    case 'property': {
      const equalsIndex = value.indexOf('=');
      const name = (equalsIndex === -1 ? value : value.slice(0, equalsIndex)).trim().toLowerCase();
      const propertyValue = equalsIndex === -1 ? null : value.slice(equalsIndex + 1).trim().toLowerCase();
      if (name === '') throw new RuleError(`"${source}": property name is empty`);
      if (propertyValue === '') throw new RuleError(`"${source}": property value is empty (drop "=" to match any value)`);
      return { kind: 'property', name, value: propertyValue, source };
    }
    default:
      throw new RuleError(`"${source}": unknown rule type "${kind}" (use page, namespace, tag, journal or property)`);
  }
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
  if (source.length > MAX_PILL) throw new RuleError(`"${source.slice(0, 40)}…" is too long: ${MAX_PILL} characters at most`);
  const regularExpressionMatch = /^\/(.+)\/([a-z]*)$/.exec(source);
  if (regularExpressionMatch) {
    if (regularExpressionMatch[2] !== '' && regularExpressionMatch[2] !== 'i') throw new RuleError(`"${source}": the only flag it can have is i`);
    try {
      return { kind: 'regex', re: new RegExp(regularExpressionMatch[1] as string, 'i'), source };
    } catch (error) {
      throw new RuleError(`"${source}" isn't a valid regular expression: ${(error as Error).message.split(': ').at(-1)}`);
    }
  }
  const pageMatch = /^\[\[(.+)\]\]$/.exec(source);
  if (pageMatch) return { kind: 'page', title: (pageMatch[1] as string).trim().toLowerCase(), source };
  if (source.startsWith('#')) {
    const tag = source.slice(1).replace(/^\[\[(.*)\]\]$/, '$1').trim().toLowerCase();
    if (tag === '') throw new RuleError(`"${source}": the tag's name is missing`);
    return { kind: 'tag', tag, source };
  }
  const propertyMatch = /^([^\s:][^:]*?)\s*::\s*(.*)$/.exec(source);
  if (propertyMatch) return { kind: 'property', name: (propertyMatch[1] as string).toLowerCase(), value: propertyMatch[2] === '' ? null : (propertyMatch[2] as string).toLowerCase(), source };
  // No space after the colon and lower case, so a page called "Page: notes" stays a page.
  if (/^(page|namespace|tag|journal|property):\S/.test(source)) return { ...parseRule(source), source };
  return { kind: 'page', title: source.toLowerCase(), source };
}
