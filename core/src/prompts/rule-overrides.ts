import { UserInstructionsError } from './user-instructions.ts';

/** The editable replacement for a built-in system prompt remains deliberately bounded. */
export const MAX_SYSTEM_RULES_CHARS = 20_000;

/**
 * Normalizes the user-owned rule override that may replace a caller-supplied
 * built-in prompt. Code-enforced privacy, approvals and tool boundaries remain
 * outside this text.
 */
export function cleanSystemRules(raw: unknown): string {
  if (typeof raw !== 'string') throw new UserInstructionsError('"rules" must be a string');
  const text = raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (text.length > MAX_SYSTEM_RULES_CHARS) {
    throw new UserInstructionsError(`rules are too long (max ${MAX_SYSTEM_RULES_CHARS} characters)`);
  }
  return text;
}
