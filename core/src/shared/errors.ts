/** Converts an unknown failure to a safe, non-empty message without exposing an arbitrary value. */
export function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim() !== '') return error.message.trim();

  return fallback;
}
