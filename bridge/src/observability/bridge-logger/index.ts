import type { LogLevel } from './types.ts';
import { ErrorDocument, diagnosticSummary, failureTimeline } from './error-document.ts';
import type { TurnTrace } from '../../../../core/src/observability/turn-traces.ts';

let documentLog: ErrorDocument | undefined;

export function startErrorDocument(directory: string): ErrorDocument {
  documentLog = new ErrorDocument(directory);
  documentLog.record('INFO', 'Bridge started');
  return documentLog;
}

export function recordFailedTurn(trace: TurnTrace): void {
  const summary = failureTimeline(trace);
  if (summary) documentLog?.record('ERROR', summary);
}

/**
 * Minimal stderr logger. Never pass note content, prompts, model output or tokens here:
 * log what happened (method, path, status, ids, counts), not what was said.
 */

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function threshold(): number {
  const env = (process.env.LOGSEQ_AI_LOG_LEVEL ?? 'info') as LogLevel;
  return ORDER[env] ?? ORDER.info;
}

function emit(level: LogLevel, message: string, fields?: Record<string, unknown>): void {
  if (level === 'warn' || level === 'error') {
    documentLog?.record(level === 'warn' ? 'WARN' : 'ERROR', diagnosticSummary(message, fields));
  }
  if (ORDER[level] < threshold()) return;

  const line = fields ? `${message} ${JSON.stringify(fields)}` : message;
  process.stderr.write(`${new Date().toISOString()} ${level.toUpperCase()} ${line}\n`);
}

export const log = {
  debug: (message: string, fields?: Record<string, unknown>) => emit('debug', message, fields),
  info: (message: string, fields?: Record<string, unknown>) => emit('info', message, fields),
  warn: (message: string, fields?: Record<string, unknown>) => emit('warn', message, fields),
  error: (message: string, fields?: Record<string, unknown>) => emit('error', message, fields),
};
