const REGULAR_EXPRESSION_SPECIAL_CHARACTERS = /[.*+?^${}()|[\]\\]/g;

/** Escapes literal text for a regular expression in either supported runtime. */
export function escapeRegularExpression(value: string): string {
  return value.replace(REGULAR_EXPRESSION_SPECIAL_CHARACTERS, '\\$&');
}
