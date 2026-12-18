import { appendFile, readFile } from 'node:fs/promises';
import { writeFileAtomic } from '../../configuration/bridge-configuration/index.ts';
import { log, recordFailedTurn } from '../bridge-logger/index.ts';
import type { TurnTrace } from '../../../../core/src/observability/turn-traces.ts';

export { TurnTraceRecorder, traceErrorCode, traceUsage } from '../../../../core/src/observability/turn-traces.ts';
export type {
  TraceCounts,
  TraceStepEnd,
  TraceStepKind,
  TraceStepStart,
  TraceStepStatus,
  TraceTokenUsage,
  TurnTrace,
  TurnTraceStep,
} from '../../../../core/src/observability/turn-traces.ts';

/** Per file, so parallel chats never interleave JSON lines. */
const queues = new Map<string, Promise<unknown>>();

/** Append-only per-turn trace storage, separate from human-readable chat activity and audit data. */
export class TraceLog {
  readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  #enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = (queues.get(this.file) ?? Promise.resolve()).then(operation);
    queues.set(
      this.file,
      run.catch(() => undefined),
    );
    return run;
  }

  record(trace: TurnTrace): Promise<void> {
    recordFailedTurn(trace);
    const line = `${JSON.stringify(trace)}\n`;
    return this.#enqueue(() => appendFile(this.file, line, { mode: 0o600 })).catch(() => {
      log.warn('trace write failed');
    });
  }

  /** Erase a deleted chat's IDs from trace history just as AuditLog does. */
  forget(chatId: string): Promise<void> {
    return this.#enqueue(async () => {
      const content = await readFile(this.file, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return '';

        throw error;
      });
      const kept = content.split('\n').filter((line) => {
        if (line === '') return false;

        try {
          return (JSON.parse(line) as { chatId?: unknown }).chatId !== chatId;
        } catch {
          return true;
        }
      });
      await writeFileAtomic(this.file, kept.map((line) => `${line}\n`).join(''));
    });
  }
}
