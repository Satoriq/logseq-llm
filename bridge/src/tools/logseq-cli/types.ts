export type CliValue = string | number | boolean;

export type CliRequest = {
  /** e.g. ['show'], ['search', 'block'], ['list', 'task']. */
  command: readonly string[];
  options?: Record<string, CliValue | undefined>;
  /** Graph name; null = the CLI's current graph. */
  graph: string | null;
  /** Must be true for upsert/remove (set only by the approved-write path). */
  allowWrite?: boolean;
  timeoutMs?: number;
};

export type CliResult = {
  ok: boolean;
  exitCode: number;
  /** Parsed JSON stdout when it parsed, else null. */
  json: unknown;
  stdout: string;
  stderr: string;
  durationMs: number;
};

export type LogseqCliOptions = {
  bin: string;
  writeGraphs: readonly string[];
  timeoutMs: number;
  concurrency: number;
};
