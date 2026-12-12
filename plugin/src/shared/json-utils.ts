/** Parses untrusted JSON without making callers repeat try/catch boilerplate. */
export function parseJson(text: string): unknown | null {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Parses JSON only when its top-level value is an object, matching persisted settings needs. */
export function parseJsonObject(text: string): object | null {
  const parsedValue = parseJson(text);
  return parsedValue !== null && typeof parsedValue === 'object' && !Array.isArray(parsedValue) ? parsedValue : null;
}
