import type { PropertyInfo } from './graph-entities.ts';
import { ToolInputError } from '../tools/tool-contracts.ts';

/**
 * Browser-safe rules for property names, types and values shared by graph
 * readers and writers. Runtime graph access and mutation stay outside core.
 */

/** Types the AI may give values to. */
export const SETTABLE_TYPES: ReadonlySet<string> = new Set(['default', 'number', 'checkbox', 'date', 'datetime', 'url', 'node']);

/**
 * Logseq's own properties the AI may change: every one Logseq DB 2.0.2 shows in its UI with a
 * value type above (read from a live graph, 2026-12-07), except the publishing ones, which
 * would put a page on the web (privacy). Hidden built-ins never reach a reader.
 */
export const EDITABLE_BUILT_INS: ReadonlySet<string> = new Set([
  'logseq.property/status',
  'logseq.property/priority',
  'logseq.property/deadline',
  'logseq.property/scheduled',
  'logseq.property/description',
  'logseq.property/assignee',
  'logseq.property/exclude-from-graph-view',
  'logseq.property/hide-empty-value',
  'logseq.property/enable-history?',
  'logseq.property/query',
  'logseq.property.class/enable-bidirectional?',
  'logseq.property.class/hide-from-node',
]);

/** Your own properties and those other plugins made (their values; the plugin keeps the schema). */
const SETTABLE_OWNERS = /^(?:user\.property|plugin\.property\.[^/]+)\//u;

export function canSet(info: PropertyInfo): boolean {
  if (info.type === null || !SETTABLE_TYPES.has(info.type)) return false;
  if (info.builtIn) return EDITABLE_BUILT_INS.has(info.ident);
  return SETTABLE_OWNERS.test(info.ident);
}

/** How a type is described to the model (also the value format it should send). */
export function typeLabel(info: PropertyInfo): string {
  let label: string;
  if (info.choices.length > 0) label = `one of: ${info.choices.map((choice) => choice.title).join(', ')}`;
  else {
    switch (info.type) {
      case 'default': label = 'text'; break;
      case 'number': label = 'number'; break;
      case 'checkbox': label = 'true/false'; break;
      case 'date': label = 'date YYYY-MM-DD (an existing journal day)'; break;
      case 'datetime': label = 'date and time YYYY-MM-DD or YYYY-MM-DD HH:mm'; break;
      case 'url': label = 'web address'; break;
      case 'node': label = 'link to a page ([[Title]]) or block ((uuid))'; break;
      case 'page': label = 'page link'; break;
      case 'class': label = 'tag'; break;
      case 'property': label = 'property'; break;
      case 'asset': label = 'file'; break;
      default: label = info.type ?? 'unknown';
    }
  }
  return info.many ? `${label}; several values` : label;
}

/**
 * Finds a property by case-insensitive title or exact ident. A user property
 * wins over a built-in title collision; ambiguous user titles require an ident.
 */
export function resolveProperty(props: ReadonlyMap<string, PropertyInfo>, name: string): PropertyInfo | null {
  const normalizedName = name.trim().replace(/::$/, '').trim();
  const exact = props.get(normalizedName);
  if (exact) return exact;
  const lowercaseName = normalizedName.toLowerCase();
  const matchingProperties = [...props.values()].filter((property) => property.title.toLowerCase() === lowercaseName);
  const userProperties = matchingProperties.filter((property) => !property.builtIn);
  if (userProperties.length > 1) {
    throw new ToolInputError(`several properties are called "${normalizedName}": use one of ${userProperties.map((property) => property.ident).join(', ')}`);
  }
  return userProperties[0] ?? matchingProperties[0] ?? null;
}

/** "2026-11-05" → 20261105, or null when it is not a real calendar day. */
export function parseDay(text: string): number | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!dateMatch) return null;
  const [year, month, day] = [Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3])];
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return year * 10000 + month * 100 + day;
}

/** "2026-11-05" or "2026-11-05 14:30" (or T) → local-time milliseconds. */
export function parseDateTime(text: string): number | null {
  const dateTimeMatch = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{1,2}):(\d{2}))?$/.exec(text.trim());
  if (!dateTimeMatch) return null;
  const day = parseDay(dateTimeMatch[1] as string);
  if (day === null) return null;
  const hour = dateTimeMatch[2] === undefined ? 0 : Number(dateTimeMatch[2]);
  const minute = dateTimeMatch[3] === undefined ? 0 : Number(dateTimeMatch[3]);
  if (hour > 23 || minute > 59) return null;
  return new Date(Math.floor(day / 10000), (Math.floor(day / 100) % 100) - 1, day % 100, hour, minute).getTime();
}
