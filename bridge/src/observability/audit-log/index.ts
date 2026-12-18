import { appendFile, readFile } from 'node:fs/promises';
import { writeFileAtomic } from '../../configuration/bridge-configuration/index.ts';
import { log } from '../bridge-logger/index.ts';
import type { AuditEntry } from './types.ts';

export type { AuditEntry } from './types.ts';

/**
 * Append-only audit log (JSON lines, mode 0600). It records what was sent where,
 * by id, never the content itself.
 */
/** Per file, as several AuditLogs write to one, and forget rewrites it. */
const queues = new Map<string, Promise<unknown>>();

export class AuditLog {
  readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  #enqueue<T>(op: () => Promise<T>): Promise<T> {
    const run = (queues.get(this.file) ?? Promise.resolve()).then(op);
    queues.set(
      this.file,
      run.catch(() => undefined),
    );
    return run;
  }

  /** Takes a deleted chat out of the log, so not even its ids stay. */
  forget(chatId: string): Promise<void> {
    return this.#enqueue(async () => {
      const text = await readFile(this.file, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '';

        throw error;
      });
      const kept = text.split('\n').filter((line) => {
        if (line === '') return false;
        // A torn or hand-edited line can no longer be parsed, but it may still contain the
        // deleted chat's id. Do not leave that trace behind just because JSON is malformed.
        if (line.includes(chatId)) return false;

        try {
          return (JSON.parse(line) as { chatId?: unknown }).chatId !== chatId;
        } catch {
          return true;
        }
      });
      await writeFileAtomic(this.file, kept.map((keptLine) => `${keptLine}\n`).join(''));
    });
  }

  record(entry: AuditEntry): Promise<void> {
    const line = `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`;
    // Serialize appends so lines never interleave.
    return this.#enqueue(() => appendFile(this.file, line, { mode: 0o600 })).catch(() => {
      log.warn('audit write failed');
    });
  }
}
