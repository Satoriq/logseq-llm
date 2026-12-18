import { readFile, stat, unlink } from 'node:fs/promises';
import {
  cleanUserInstructions,
  MAX_USER_INSTRUCTION_CHARS,
  systemPromptWithUserInstructions,
  UserInstructionsError,
} from '../../../core/src/prompts/user-instructions.ts';
import { cleanSystemRules, MAX_SYSTEM_RULES_CHARS } from '../../../core/src/prompts/rule-overrides.ts';
import { writeFileAtomic } from '../configuration/bridge-configuration/index.ts';
import { NO_INSTRUCTIONS } from './custom-instructions-constants.ts';

/**
 * Your own instructions for the AI ("custom instructions"), edited in the panel.
 *
 * Stored in <data>/instructions.md (mode 0600), outside the repo and outside Logseq, so
 * each person on each Mac account has their own. They're added to the end of the built-in
 * system prompt on every turn. The built-in rules on privacy, approvals and treating notes
 * as data stay first and win; those are also enforced in code, whatever the prompt says.
 *
 * The built-in rules can be edited too, into <data>/rules.md. With no such file they're the ones
 * that came with this version, so an edit is only kept for as long as it differs. This is only
 * words to the model: the filter, the approvals and the wrapper around every read stay in code.
 * Only the panel's token can reach this, so a model can't rewrite its own rules.
 */

export const MAX_INSTRUCTION_CHARS = MAX_USER_INSTRUCTION_CHARS;
export const MAX_RULES_CHARS = MAX_SYSTEM_RULES_CHARS;

/** Bridge compatibility name for the browser-safe custom-instruction error. */
export { UserInstructionsError as InstructionsError };

export function cleanInstructions(raw: unknown): string {
  return cleanUserInstructions(raw);
}

/** The built-in prompt, then your instructions, then the memory section (memory/memory-page.ts), as Claude gets it. */
export function systemPromptWith(base: string, user: string, memory = ''): string {
  return systemPromptWithUserInstructions(base, user, memory);
}

export class Instructions {
  readonly file: string;
  /** The rules that came with this version. */
  readonly builtIn: string;
  #rulesFile: string;

  constructor(options: { file: string; rulesFile: string; builtIn: string }) {
    this.file = options.file;
    this.#rulesFile = options.rulesFile;
    this.builtIn = options.builtIn;
  }

  /** The rules in force. A file that's empty or broken is ignored, so there are always rules. */
  async rules(): Promise<{ text: string; edited: boolean }> {
    try {
      const text = cleanSystemRules(await readFile(this.#rulesFile, 'utf8'));
      if (text !== '') return { text, edited: true };
    } catch (error) {
      if (!(error instanceof UserInstructionsError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }

    return { text: this.builtIn.trim(), edited: false };
  }

  /** Saves your rules. Null, or the same text as the default, means the default again. */
  async setRules(raw: unknown): Promise<{ text: string; edited: boolean }> {
    const text = raw === null ? null : cleanSystemRules(raw);
    if (text === '') throw new UserInstructionsError('the rules can\'t be empty; use "Back to the default" instead');

    if (text === null || text === this.builtIn.trim()) {
      await unlink(this.#rulesFile).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
    } else {
      await writeFileAtomic(this.#rulesFile, `${text}\n`);
    }

    return this.rules();
  }

  async get(): Promise<{ text: string; updatedAt: number | null }> {
    try {
      const [text, st] = await Promise.all([readFile(this.file, 'utf8'), stat(this.file)]);
      return { text: cleanInstructions(text), updatedAt: st.mtimeMs };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return NO_INSTRUCTIONS;
      if (error instanceof UserInstructionsError) return NO_INSTRUCTIONS; // a broken file is ignored, not half-used

      throw error;
    }
  }

  /** Saves (empty = delete). Returns what was stored. */
  async set(raw: unknown): Promise<{ text: string; updatedAt: number | null }> {
    const text = cleanInstructions(raw);

    if (text === '') {
      await unlink(this.file).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
      return NO_INSTRUCTIONS;
    }

    await writeFileAtomic(this.file, `${text}\n`);
    return this.get();
  }

  /** What a turn sends as the system prompt (plus the memory section, if any). */
  async systemPrompt(memory = ''): Promise<string> {
    return systemPromptWith((await this.rules()).text, (await this.get()).text, memory);
  }
}
