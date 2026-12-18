/**
 * `DB.datascriptQuery` turns keyword keys into short JavaScript names and includes convenience
 * fields (`content`, `full-title`) that are not in the Companion's fixed pulls. Keep only the
 * exact pull surface so the SDK adapter has the same privacy boundary as the CLI adapter.
 */

const LEADING_COLON = /^:/;

const KEY_ALIASES: ReadonlyMap<string, string> = new Map([
  ['db/id', 'db/id'],
  ['id', 'db/id'],
  ['db/ident', 'db/ident'],
  ['ident', 'db/ident'],
  ['block/uuid', 'block/uuid'],
  ['uuid', 'block/uuid'],
  ['block/title', 'block/title'],
  ['title', 'block/title'],
  ['block/name', 'block/name'],
  ['name', 'block/name'],
  ['block/order', 'block/order'],
  ['order', 'block/order'],
  ['block/journal-day', 'block/journal-day'],
  ['journal-day', 'block/journal-day'],
  ['journalDay', 'block/journal-day'],
  ['block/created-at', 'block/created-at'],
  ['created-at', 'block/created-at'],
  ['createdAt', 'block/created-at'],
  ['block/updated-at', 'block/updated-at'],
  ['updated-at', 'block/updated-at'],
  ['updatedAt', 'block/updated-at'],
  ['block/page', 'block/page'],
  ['page', 'block/page'],
  ['block/parent', 'block/parent'],
  ['parent', 'block/parent'],
  ['block/tags', 'block/tags'],
  ['tags', 'block/tags'],
  ['block/refs', 'block/refs'],
  ['refs', 'block/refs'],
  ['block/alias', 'block/alias'],
  ['alias', 'block/alias'],
  ['logseq.property/type', 'logseq.property/type'],
  ['type', 'logseq.property/type'],
  ['db/cardinality', 'db/cardinality'],
  ['cardinality', 'db/cardinality'],
  ['logseq.property/public?', 'logseq.property/public?'],
  ['public?', 'logseq.property/public?'],
  ['public', 'logseq.property/public?'],
  ['block/_closed-value-property', 'block/_closed-value-property'],
  ['_closed-value-property', 'block/_closed-value-property'],
  ['closed-value-property', 'block/_closed-value-property'],
  ['block/closed-value-property', 'block/closed-value-property'],
  ['logseq.property/value', 'logseq.property/value'],
  ['value', 'logseq.property/value'],
  ['logseq.property/created-from-property', 'logseq.property/created-from-property'],
  ['created-from-property', 'logseq.property/created-from-property'],
  ['logseq.property/status', 'logseq.property/status'],
  ['status', 'logseq.property/status'],
]);

const PROPERTY_IDENT =
  /^(?:user\.property|plugin\.property(?:\.[A-Za-z0-9_-]{1,80})?|logseq\.property(?:\.[A-Za-z0-9-]+)?)\/[A-Za-z0-9*+!_?<>=-]{1,160}$/;

function toRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function canonicalKey(rawKey: string): string | null {
  const key = rawKey.startsWith(':') ? rawKey.slice(1) : rawKey;
  const alias = KEY_ALIASES.get(key);
  if (alias) return alias;

  return PROPERTY_IDENT.test(key) ? key : null;
}

function normalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeValue);

  const raw = toRecord(value);
  return raw ? normalizeSdkEntity(raw) : value;
}

function resultTuples(result: unknown): unknown[] {
  const wrapped = toRecord(toRecord(result)?.data)?.result;
  if (Array.isArray(wrapped)) return wrapped;

  return Array.isArray(result) ? result : [];
}

/** Number of tuples the host returned before any entity map is normalized. */
export function sdkResultTupleCount(result: unknown): number {
  return resultTuples(result).length;
}

/** Normalizes one SDK pull result and drops all fields outside the fixed graph-read surface. */
export function normalizeSdkEntity(raw: Record<string, unknown>): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};

  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const key = canonicalKey(rawKey);
    if (key === null) continue;

    const value = normalizeValue(rawValue);
    // The SDK preserves the leading ':' on keyword *values* (not just map keys). Core stores
    // idents without it, matching CLI query JSON and the property pull-pattern contract.
    normalized[key] = key === 'db/ident' && typeof value === 'string' ? value.replace(LEADING_COLON, '') : value;
  }

  return normalized;
}

/** Converts direct SDK result tuples (or a compatibility response wrapper) into normalized rows. */
export function sdkResultRows(result: unknown): Record<string, unknown>[] {
  const rows = resultTuples(result);
  const normalizedRows: Record<string, unknown>[] = [];

  for (const row of rows) {
    const cell: unknown = Array.isArray(row) ? row[0] : row;
    const entity = toRecord(cell);
    if (entity) normalizedRows.push(normalizeSdkEntity(entity));
  }

  return normalizedRows;
}

/** Extracts numeric IDs from a direct Datascript tuple result without accepting arbitrary values. */
export function sdkResultIds(result: unknown): number[] {
  const rows = resultTuples(result);
  const ids: number[] = [];

  for (const row of rows) {
    const cell: unknown = Array.isArray(row) ? row[0] : row;

    if (typeof cell === 'number' && Number.isSafeInteger(cell)) ids.push(cell);
    else {
      const entity = toRecord(cell);
      const id = entity ? normalizeSdkEntity(entity)['db/id'] : null;
      if (typeof id === 'number' && Number.isSafeInteger(id)) ids.push(id);
    }
  }

  return ids;
}
