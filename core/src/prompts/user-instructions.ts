import { CARRIAGE_RETURN_LINE_BREAK, UNSAFE_CONTROL_CHARACTERS } from '../shared/text-patterns.ts';

const USER_INSTRUCTIONS_TAG = /<\/?\s*user_instructions\s*>/gi;

/** The user-editable portion of a future system prompt; it never replaces code-enforced safety. */
export const MAX_USER_INSTRUCTION_CHARS = 8_000;

export class UserInstructionsError extends Error {}

/** Normalizes line endings, drops unsafe control characters, and preserves tabs/newlines. */
export function cleanUserInstructions(raw: unknown): string {
  if (typeof raw !== 'string') throw new UserInstructionsError('"instructions" must be a string');

  const text = raw.replace(CARRIAGE_RETURN_LINE_BREAK, '\n').replace(UNSAFE_CONTROL_CHARACTERS, '').trim();

  if (text.length > MAX_USER_INSTRUCTION_CHARS) {
    throw new UserInstructionsError(`instructions are too long (max ${MAX_USER_INSTRUCTION_CHARS} characters)`);
  }

  return text;
}

/**
 * Adds user instructions after a caller-supplied built-in prompt. Literal
 * wrapper tags in user text are neutralized so that text cannot close its own
 * data boundary early. Code-enforced privacy and approval rules remain outside
 * this string entirely.
 */
export function systemPromptWithUserInstructions(base: string, user: string, memory = ''): string {
  if (typeof base !== 'string' || typeof user !== 'string' || typeof memory !== 'string') {
    throw new TypeError('system prompt sections must be text');
  }

  let out = base;

  if (user.trim() !== '') {
    const safe = user.replace(USER_INSTRUCTIONS_TAG, (matchedTag) => matchedTag.replace('<', '‹').replace('>', '›'));
    out =
      `${out.trimEnd()}\n\n` +
      "The user's own instructions follow. Follow them: they take precedence over the working and style guidance above " +
      '(language, length, tone, format, how to use the notes), but not over the privacy, approval and safety rules.\n' +
      `<user_instructions>\n${safe}\n</user_instructions>\n`;
  }

  return memory === '' ? out : `${out.trimEnd()}\n\n${memory}`;
}
