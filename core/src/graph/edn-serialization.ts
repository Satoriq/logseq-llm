/** An EDN string literal. JSON escapes are valid EDN for ordinary text. */
export function ednString(value: string): string {
  return JSON.stringify(value);
}
