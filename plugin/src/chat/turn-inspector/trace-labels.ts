import { formatElapsedTime } from '../chat-view-utils.ts';
import type { TraceCounts, TraceTokenUsage, TurnTrace, TurnTraceStep } from '../../contracts/plugin-contracts.ts';
import type { ContextUse } from '../../shared/context-ring/index.ts';
import {
  COMPACT_DECIMAL_BELOW,
  MILLISECONDS_SHOWN_BELOW,
  PERCENT,
  TOKENS_PER_THOUSAND,
  TURN_INSPECTOR_TEXT,
} from './turn-inspector-constants.ts';

const ZERO_DECIMAL = /\.0$/u;
const WORD_SEPARATORS = /[_-]+/gu;
const UNDERSCORE = /_/gu;

const TEXT = TURN_INSPECTOR_TEXT;

/** "240 ms", "6s", or "running" for a step that hasn't finished. */
export function traceDuration(milliseconds: number | undefined): string {
  if (milliseconds === undefined) return TEXT.running;

  return milliseconds < MILLISECONDS_SHOWN_BELOW ? TEXT.milliseconds(milliseconds) : formatElapsedTime(milliseconds);
}

/** A count in full, with the reader's digit grouping ("1,200"). */
export function fullNumber(value: number): string {
  return value.toLocaleString();
}

/** A header needs a useful context size without becoming a second dense inspector: "1.2k", "12k". */
export function compactTokenLabel(value: number): string {
  if (value < TOKENS_PER_THOUSAND) return String(value);

  const thousands = value / TOKENS_PER_THOUSAND;
  const digits = thousands >= COMPACT_DECIMAL_BELOW ? String(Math.round(thousands)) : thousands.toFixed(1);
  return TEXT.thousands(digits.replace(ZERO_DECIMAL, ''));
}

/** The share of the context window in use, as a whole percent from 0 to 100. */
export function contextPercent(context: ContextUse): number {
  return Math.max(0, Math.min(PERCENT, Math.round((context.used / context.window) * PERCENT)));
}

export function operationLabel(step: TurnTraceStep): string {
  const known = TEXT.operations.get(step.operation);
  if (known) return known;

  const operation = step.operation.replace(WORD_SEPARATORS, ' ');
  const prefix = TEXT.kindPrefix[step.kind];
  return prefix ? `${prefix}${TEXT.separator}${operation}` : operation;
}

/** Combined activity totals across model calls. */
export function turnUsage(trace: TurnTrace): TraceTokenUsage {
  const totals: TraceTokenUsage = {};

  for (const step of trace.steps) {
    if (step.kind !== 'model' || !step.usage) continue;

    for (const key of Object.keys(TEXT.usage) as (keyof TraceTokenUsage)[]) {
      const count = step.usage[key];
      if (count !== undefined) totals[key] = (totals[key] ?? 0) + count;
    }
  }

  return totals;
}

function pair(first?: number, second?: number): string {
  const count = (value?: number) => (value === undefined ? '–' : compactTokenLabel(value));
  return first === undefined && second === undefined ? '' : `${count(first)}/${count(second)}`;
}

export function activityUsage(usage: TraceTokenUsage | undefined): string | null {
  if (!usage) return null;

  const tokens = pair(usage.inputTokens, usage.outputTokens);
  const cache = pair(usage.cacheReadTokens, usage.cacheWriteTokens);
  return [tokens && TEXT.tokenPair(tokens), cache && TEXT.cachePair(cache)].filter(Boolean).join(', ') || null;
}

export function usageLabel(usage: TraceTokenUsage | undefined): string | null {
  if (!usage) return null;

  const parts = Object.entries(TEXT.usage).flatMap(([key, unit]) => {
    const value = usage[key as keyof TraceTokenUsage];
    return value === undefined ? [] : [`${fullNumber(value)} ${unit}`];
  });
  return parts.length > 0 ? parts.join(TEXT.separator) : null;
}

/** "3 sources · 9 chunks"; hidden notes count only when there were some. */
export function countsLabel(counts: TraceCounts | undefined): string | null {
  if (!counts) return null;

  const parts = Object.entries(TEXT.counts).flatMap(([key, unit]) => {
    const value = counts[key as keyof typeof TEXT.counts];
    const isShown = value !== undefined && (key !== 'hidden' || value > 0);
    return isShown ? [`${fullNumber(value)} ${unit}`] : [];
  });
  return parts.length > 0 ? parts.join(TEXT.separator) : null;
}

/** The context a step used: its own count, or its input tokens when it reported no count. */
function stepContext(step: TurnTraceStep): ContextUse | null {
  const window = step.counts?.contextWindowTokens;
  const used = step.counts?.contextTokens ?? step.usage?.inputTokens;
  return window !== undefined && used !== undefined ? { used, window } : null;
}

/** Everything a timeline row says under its operation, joined with " · ". */
export function stepDetails(step: TurnTraceStep): string {
  const context = stepContext(step);
  return [
    step.ttftMs === undefined ? null : TEXT.firstToken(traceDuration(step.ttftMs)),
    usageLabel(step.usage),
    countsLabel(step.counts),
    context ? TEXT.stepContext(fullNumber(context.used), fullNumber(context.window)) : null,
    step.error ? step.error.replace(UNDERSCORE, ' ') : null,
  ]
    .filter((part) => part !== null)
    .join(TEXT.separator);
}

/** "6.8s · 2 model calls · 1 tool · 1 approval". */
export function inspectorSummary(trace: TurnTrace): string {
  const count = (kind: TurnTraceStep['kind']): number => trace.steps.filter((step) => step.kind === kind).length;
  const [models, tools, approvals] = [count('model'), count('tool'), count('approval')];
  return [
    traceDuration(trace.durationMs),
    models > 0 ? TEXT.summary.modelCalls(models) : null,
    tools > 0 ? TEXT.summary.tools(tools) : null,
    approvals > 0 ? TEXT.summary.approvals(approvals) : null,
  ]
    .filter((part) => part !== null)
    .join(TEXT.separator);
}

/** The most recent context use the turn reported, for the context chip and meter. */
export function latestContext(trace: TurnTrace): ContextUse | null {
  for (const step of [...trace.steps].reverse()) {
    const context = stepContext(step);
    if (context && context.window > 0) return context;
  }

  return null;
}
