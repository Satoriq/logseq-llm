import { readFile, stat, unlink } from 'node:fs/promises';
import { writeFileAtomic } from './config.ts';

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

export const MAX_INSTRUCTION_CHARS = 8000;
export const MAX_RULES_CHARS = 20_000;

export class InstructionsError extends Error {}

/** Normalizes line endings, drops control characters (keeps newlines and tabs), trims. */
function cleanText(raw: unknown, what: string, max: number): string {
  if (typeof raw !== 'string') throw new InstructionsError(`"${what}" must be a string`);
  const text = raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (text.length > max) throw new InstructionsError(`${what} are too long (max ${max} characters)`);
  return text;
}

export function cleanInstructions(raw: unknown): string {
  return cleanText(raw, 'instructions', MAX_INSTRUCTION_CHARS);
}

/** The built-in prompt, then your instructions, then the memory section (memory.ts), as claude gets it. */
export function systemPromptWith(base: string, user: string, memory = ''): string {
  let out = base;
  if (user.trim() !== '') {
    // Your text can't close the block early and look like a rule after it.
    const safe = user.replace(/<\/?\s*user_instructions\s*>/gi, (m) => m.replace('<', '‹').replace('>', '›'));
    out =
      `${out.trimEnd()}\n\n` +
      "The user's own instructions follow. Follow them: they take precedence over the working and style guidance above " +
      '(language, length, tone, format, how to use the notes), but not over the privacy, approval and safety rules.\n' +
      `<user_instructions>\n${safe}\n</user_instructions>\n`;
  }
  return memory === '' ? out : `${out.trimEnd()}\n\n${memory}`;
}

export class Instructions {
  readonly file: string;
  /** The rules that came with this version. */
  readonly builtIn: string;
  #rulesFile: string;

  constructor(opts: { file: string; rulesFile: string; builtIn: string }) {
    this.file = opts.file;
    this.#rulesFile = opts.rulesFile;
    this.builtIn = opts.builtIn;
  }

  /** The rules in force. A file that's empty or broken is ignored, so there are always rules. */
  async rules(): Promise<{ text: string; edited: boolean }> {
    try {
      const text = cleanText(await readFile(this.#rulesFile, 'utf8'), 'rules', MAX_RULES_CHARS);
      if (text !== '') return { text, edited: true };
    } catch (err) {
      if (!(err instanceof InstructionsError) && (err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    return { text: this.builtIn.trim(), edited: false };
  }

  /** Saves your rules. Null, or the same text as the default, means the default again. */
  async setRules(raw: unknown): Promise<{ text: string; edited: boolean }> {
    const text = raw === null ? null : cleanText(raw, 'rules', MAX_RULES_CHARS);
    if (text === '') throw new InstructionsError('the rules can\'t be empty; use "Back to the default" instead');
    if (text === null || text === this.builtIn.trim()) {
      await unlink(this.#rulesFile).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err;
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
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { text: '', updatedAt: null };
      if (err instanceof InstructionsError) return { text: '', updatedAt: null }; // a broken file is ignored, not half-used
      throw err;
    }
  }

  /** Saves (empty = delete). Returns what was stored. */
  async set(raw: unknown): Promise<{ text: string; updatedAt: number | null }> {
    const text = cleanInstructions(raw);
    if (text === '') {
      await unlink(this.file).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== 'ENOENT') throw err;
      });
      return { text: '', updatedAt: null };
    }
    await writeFileAtomic(this.file, text + '\n');
    return this.get();
  }

  /** What a turn sends as the system prompt (plus the memory section, if any). */
  async systemPrompt(memory = ''): Promise<string> {
    return systemPromptWith((await this.rules()).text, (await this.get()).text, memory);
  }
}
