import { isRecord } from './guards.ts';

/** Readers for one field of untrusted JSON: each returns the value only when it has the expected type. */
export type Data = Record<string, unknown>;

export function readText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function readFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function readBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

/** The object itself, or an empty one, so that fields of a missing part read as undefined. */
export function readRecord(value: unknown): Data {
  return isRecord(value) ? value : {};
}

/** The array itself, or an empty one. */
export function readList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Every element of `value` read by `read`, or null when it isn't an array or one element fails. */
export function listOf<Item>(value: unknown, read: (item: unknown) => Item | undefined): Item[] | null {
  if (!Array.isArray(value)) return null;

  const items: Item[] = [];

  for (const raw of value) {
    const item = read(raw);
    if (item === undefined) return null;

    items.push(item);
  }

  return items;
}

/** The required text fields of `data`, or null when one is missing or not a string. */
export function requiredText<Key extends string>(data: Data, keys: readonly Key[]): Record<Key, string> | null {
  const fields: Partial<Record<Key, string>> = {};

  for (const key of keys) {
    const value = readText(data[key]);
    if (value === undefined) return null;

    fields[key] = value;
  }

  return fields as Record<Key, string>;
}
