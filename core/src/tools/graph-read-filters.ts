import { LEADING_HASH } from '../shared/text-patterns.ts';
import { ToolInputError } from './tool-contracts.ts';

const FILTER_NAME_UNSAFE_CHARACTER = /[\0\r\n,]/;
const MAX_FILTER_NAMES = 10;
const MAX_FILTER_NAME_CHARS = 100;

/** Checks a tool's list of tag or property names and joins it for the graph query. */
export function filterNames(raw: unknown, key: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;

  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_FILTER_NAMES) {
    throw new ToolInputError(`"${key}" must be a list of 1 to 10 names`);
  }

  return raw.map((value) => filterName(value, key)).join(',');
}

function filterName(value: unknown, key: string): string {
  if (typeof value !== 'string') throw new ToolInputError(`every "${key}" entry must be text`);

  const name = value.trim().replace(LEADING_HASH, '');

  if (name === '' || name.length > MAX_FILTER_NAME_CHARS || FILTER_NAME_UNSAFE_CHARACTER.test(name)) {
    throw new ToolInputError(`invalid name in "${key}"`);
  }

  return name;
}

export type ValueRange = { from?: string | undefined; to?: string | undefined };

/** "2026-11" matches "2026-11-05 14:00"; numbers compare as numbers. */
export function inRange(text: string, range: ValueRange, isNumeric: boolean): boolean {
  return isNumeric ? isNumberInRange(Number(text), range) : isTextInRange(text, range);
}

function isNumberInRange(value: number, { from, to }: ValueRange): boolean {
  if (!Number.isFinite(value)) return false;
  if (from !== undefined && value < Number(from)) return false;

  return to === undefined || value <= Number(to);
}

function isTextInRange(text: string, { from, to }: ValueRange): boolean {
  if (from !== undefined && text.slice(0, from.length) < from) return false;

  return to === undefined || text.slice(0, to.length) <= to;
}
