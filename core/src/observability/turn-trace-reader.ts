import { isRecord } from '../shared/guards.ts';
import { omitUndefined } from '../shared/objects.ts';
import type {
  TraceCounts,
  TraceStepKind,
  TraceStepStatus,
  TraceTokenUsage,
  TurnTrace,
  TurnTraceStep,
} from './turn-traces.ts';

/** Identifiers only: a trace that carries anything else (text, a label, a path) is refused whole. */
const TRACE_IDENTIFIER = /^[a-z0-9_./:-]{1,120}$/iu;
const MAX_TRACE_STEPS = 160;
const TRACE_STEP_KINDS: ReadonlySet<string> = new Set<TraceStepKind>(['retrieval', 'model', 'tool', 'approval']);
const TRACE_STEP_STATUSES: ReadonlySet<string> = new Set<TraceStepStatus>([
  'running',
  'ok',
  'error',
  'cancelled',
  'rejected',
  'skipped',
]);
const COUNT_KEYS = [
  'candidates',
  'sources',
  'chunks',
  'dimensions',
  'contextTokens',
  'contextWindowTokens',
  'hidden',
] as const satisfies readonly (keyof TraceCounts)[];
const USAGE_KEYS = [
  'inputTokens',
  'outputTokens',
  'cacheReadTokens',
  'cacheWriteTokens',
  'reasoningTokens',
] as const satisfies readonly (keyof TraceTokenUsage)[];

function traceIdentifier(value: unknown): string | undefined {
  return typeof value === 'string' && TRACE_IDENTIFIER.test(value) ? value : undefined;
}

function traceNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : undefined;
}

/** The named non-negative counts of `value`, or undefined when it has none. */
function traceNumbers<Key extends string>(
  value: unknown,
  keys: readonly Key[],
): Partial<Record<Key, number>> | undefined {
  if (!isRecord(value)) return undefined;

  const result: Partial<Record<Key, number>> = {};

  for (const key of keys) {
    const count = traceNumber(value[key]);
    if (count !== undefined) result[key] = count;
  }

  return Object.keys(result).length > 0 ? result : undefined;
}

function readStep(value: unknown): TurnTraceStep | null {
  if (!isRecord(value)) return null;

  const id = traceIdentifier(value.id);
  const operation = traceIdentifier(value.operation);
  const startedAt = traceNumber(value.startedAt);
  const { kind, status } = value;
  if (!id || !operation || startedAt === undefined) return null;
  if (typeof kind !== 'string' || !TRACE_STEP_KINDS.has(kind)) return null;
  if (typeof status !== 'string' || !TRACE_STEP_STATUSES.has(status)) return null;

  return {
    id,
    kind: kind as TraceStepKind,
    operation,
    status: status as TraceStepStatus,
    startedAt,
    ...omitUndefined({
      endedAt: traceNumber(value.endedAt),
      durationMs: traceNumber(value.durationMs),
      ttftMs: traceNumber(value.ttftMs),
      provider: traceIdentifier(value.provider),
      model: traceIdentifier(value.model),
      usage: traceNumbers(value.usage, USAGE_KEYS),
      counts: traceNumbers(value.counts, COUNT_KEYS),
      error: traceIdentifier(value.error),
    }),
  };
}

function readSteps(value: unknown): TurnTraceStep[] | null {
  if (!Array.isArray(value) || value.length > MAX_TRACE_STEPS) return null;

  const steps: TurnTraceStep[] = [];

  for (const rawStep of value) {
    const step = readStep(rawStep);
    if (!step) return null;

    steps.push(step);
  }

  return steps;
}

type TraceHead = Pick<TurnTrace, 'chatId' | 'turnId' | 'provider' | 'model' | 'effort' | 'startedAt' | 'locality'>;

function readHead(record: Record<string, unknown>): TraceHead | null {
  const head = {
    chatId: traceIdentifier(record.chatId),
    turnId: traceIdentifier(record.turnId),
    provider: traceIdentifier(record.provider),
    model: traceIdentifier(record.model),
    effort: traceIdentifier(record.effort),
    startedAt: traceNumber(record.startedAt),
  };
  const { locality } = record;
  if (Object.values(head).includes(undefined)) return null;
  if (locality !== 'local' && locality !== 'cloud') return null;

  return { ...(head as Omit<TraceHead, 'locality'>), locality };
}

/**
 * Checks a turn trace from an event before anything renders it. A trace holds identifiers and
 * numbers only, so it can never become a second transcript; `expectedTurnId` ties it to its turn.
 */
export function readTurnTrace(value: unknown, expectedTurnId: string | undefined): TurnTrace | null {
  if (!isRecord(value) || value.version !== 1) return null;

  const head = readHead(value);
  if (!head || (expectedTurnId !== undefined && head.turnId !== expectedTurnId)) return null;

  const steps = readSteps(value.steps);
  if (!steps) return null;

  return {
    version: 1,
    ...head,
    ...omitUndefined({
      endedAt: traceNumber(value.endedAt),
      durationMs: traceNumber(value.durationMs),
      outcome: traceIdentifier(value.outcome),
    }),
    steps,
  };
}
