/** Escapes literal text for a regular expression in either supported runtime. */
export function escapeRegularExpression(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
