/** Integers from here on are dates in milliseconds or other values, never entity ids. */
const ENTITY_ID_LIMIT = 1e9;
const PROPERTY_IDENT_NAMESPACE = /^:?(?:user\.property|plugin\.property\.[^/]+|logseq\.property(?:\.[a-z-]+)?)\//;
const BLOCK_ALIAS_IDENT = /^:?block\/alias$/;

/** Collects entity ids referenced from user-property attributes anywhere in a CLI JSON result. */
export function userPropertyRefIds(json: unknown): number[] {
  return [...new Set(referencedIdsIn(json))];
}

function referencedIdsIn(value: unknown): number[] {
  if (Array.isArray(value)) return value.flatMap(referencedIdsIn);
  if (value === null || typeof value !== 'object') return [];

  return Object.entries(value).flatMap(([propertyName, propertyValue]: [string, unknown]) => [
    ...(isReferenceProperty(propertyName) ? propertyReferenceIds(propertyValue) : []),
    ...referencedIdsIn(propertyValue),
  ]);
}

function isReferenceProperty(name: string): boolean {
  return PROPERTY_IDENT_NAMESPACE.test(name) || BLOCK_ALIAS_IDENT.test(name);
}

function propertyReferenceIds(propertyValue: unknown): number[] {
  const items: unknown[] = Array.isArray(propertyValue) ? propertyValue : [propertyValue];
  return items.map(referenceId).filter((id) => id !== null);
}

function referenceId(value: unknown): number | null {
  // Small integers may be ids; dates (ms) and other numbers are values.
  if (typeof value === 'number') return Number.isInteger(value) && value < ENTITY_ID_LIMIT ? value : null;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;

  const entity = value as Record<string, unknown>;
  const id = entity['db/id'] ?? entity[':db/id'];
  return typeof id === 'number' && Number.isInteger(id) ? id : null;
}
