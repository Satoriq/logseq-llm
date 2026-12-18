/** JSON-schema fragment for an opaque block UUID passed between tools. */
export function blockUuid(description: string): Record<string, unknown> {
  return { type: 'string', description };
}

/** JSON-schema fragment for a positive, bounded result limit. */
export function limitProperty(maximum: number, description?: string): Record<string, unknown> {
  return {
    type: 'integer',
    minimum: 1,
    maximum,
    ...(description === undefined ? {} : { description }),
  };
}

/** A closed tool input whose listed properties are all required. */
export function requiredInput(properties: Record<string, unknown>) {
  return objectInput(properties, Object.keys(properties));
}

/** Omit required when the tool accepts an empty argument object. */
export function objectInput<Fields extends Record<string, unknown>>(
  properties: Fields,
  required?: readonly (keyof Fields & string)[],
) {
  return { type: 'object', properties, ...(required === undefined ? {} : { required }), additionalProperties: false };
}
