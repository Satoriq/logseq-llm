import type { CliResult } from './logseq-cli/index.ts';

/** The most useful error message from a Logseq CLI result. */
export function cliMessage(cliResult: CliResult): string {
  const errorInfo = (cliResult.json as { error?: { message?: unknown } } | null)?.error;
  if (typeof errorInfo?.message === 'string') return errorInfo.message;

  const firstErrorLine = cliResult.stderr.trim().split('\n')[0] ?? '';
  return firstErrorLine === '' ? `logseq exited with ${cliResult.exitCode}` : firstErrorLine;
}

/** Numeric ids returned by Logseq's different create and update response shapes. */
export function resultIds(json: unknown): number[] {
  const data = (json as { data?: unknown } | null)?.data as Record<string, unknown> | undefined;
  const raw = data?.result ?? data?.ids ?? data?.id;
  const list: unknown[] = Array.isArray(raw) ? raw : [raw];
  return list.filter(
    (candidateId): candidateId is number => typeof candidateId === 'number' && Number.isSafeInteger(candidateId),
  );
}
