import { log } from '../../observability/bridge-logger/index.ts';
import type { CliResult } from './types.ts';

// Retain only aggregate counts. Never keep graph names or CLI output in the snapshot.
function workerSnapshot(json: unknown) {
  const rows = (json as { data?: { servers?: unknown } } | null)?.data?.servers;
  if (!Array.isArray(rows)) return { summary: 'workers=unknown', reason: 'invalid-server-list' };
  let desktop = 0,
    cli = 0,
    other = 0,
    invalid = 0;
  for (const row of rows) {
    if (typeof row?.graph !== 'string' || !row.graph.trim()) invalid++;
    else if (row['owner-source'] === 'electron') desktop++;
    else if (row['owner-source'] === 'cli') cli++;
    else other++;
  }
  return {
    summary: `workers=${rows.length} electron=${desktop} cli=${cli} other=${other} invalid=${invalid}`,
    reason: invalid ? 'invalid-worker' : !rows.length ? 'no-workers' : undefined,
  };
}

export function workerSummary(json: unknown) {
  return workerSnapshot(json).summary;
}

export function measurements(result: Partial<CliResult>, json = true): string {
  const status = !json
    ? 'text'
    : result.json != null || result.stdout?.trim() === 'null'
      ? 'parsed'
      : result.stdout?.trim()
        ? 'invalid'
        : 'empty';
  return `exitCode=${result.exitCode ?? 'unknown'} durationMs=${result.durationMs ?? 'unknown'} json=${status}`;
}

export class GraphDiagnostics {
  #workers = 'workers=unknown';
  #observed = 0;

  // Operation is supplied only from validated command names, never from argv or options.
  record(operation: string, result: CliResult | undefined, timeoutMs: number, attempt: number, elapsed: number) {
    const discovery = operation === 'server list';
    const text = operation === 'graph list' || operation === 'diagnostic';
    const snapshot = discovery ? workerSnapshot(result?.json) : undefined;
    if (snapshot) {
      this.#workers = snapshot.summary;
      this.#observed = Date.now();
    }
    const code = (result?.json as { error?: { code?: unknown } } | undefined)?.error?.code;
    let reason = snapshot?.reason;
    if (!result) reason = 'launch-error';
    else if (!result.ok)
      reason = /timed?\s*out|ETIMEDOUT/i.test(result.stderr) ? 'timeout' : (result.processError ?? 'nonzero-exit');
    else if (!text && result.json == null) reason = 'missing-json';
    else if (code) reason = 'cli-error';
    if (!reason) return;
    const details = result
      ? measurements(result, !text)
      : `exitCode=unavailable durationMs=${elapsed} json=unavailable`;
    const graphCode =
      typeof code === 'string' &&
      [
        'busy',
        'server-unavailable',
        'timeout',
        'graph-not-open',
        'graph-unavailable',
        'root-dir-permission',
        'no-graph',
        'bad-graph',
      ].includes(code)
        ? code
        : code
          ? 'other'
          : 'none';
    const age = this.#observed ? Date.now() - this.#observed : 'unknown';
    log.warn(
      `Graph CLI · ${operation} · ${reason} · ${details} timeoutMs=${timeoutMs} attempt=${attempt} graphCode=${graphCode} ${this.#workers} snapshotAgeMs=${age}`,
    );
  }
}
