/** Shared source for exact UUID checks and embedded graph references. */
export const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID_RE = new RegExp(`^${UUID_PATTERN}$`, 'i');
const LOWERCASE_UUID_RE = new RegExp(`^${UUID_PATTERN}$`);

/** Storage keys and provider sessions require canonical lowercase IDs. */
export function isLowercaseUuid(value: string): boolean {
  return LOWERCASE_UUID_RE.test(value);
}

/** Narrows untrusted JSON-like data to a non-array object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** True only for canonical UUID handles accepted by graph read and write boundaries. */
export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/** True when a caller really supplied a port with these methods; options reach the engine from plugin code too. */
export function hasMethods(value: unknown, names: readonly string[]): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    names.every((name) => typeof (value as Record<string, unknown>)[name] === 'function')
  );
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}
