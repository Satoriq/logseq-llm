import { CONTROL_CHARACTER } from '../../../core/src/shared/text-patterns.ts';

const MAX_CATALOG_TEXT_CHARS = 120;

export function displayLabel(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;

  const trimmedValue = value.trim();
  return trimmedValue.length > 0 &&
    trimmedValue.length <= MAX_CATALOG_TEXT_CHARS &&
    !CONTROL_CHARACTER.test(trimmedValue)
    ? trimmedValue
    : fallback;
}
