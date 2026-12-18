import { readFiniteNumber, readRecord, readText } from '../../../../core/src/shared/field-readers.ts';
import { MS_PER_SECOND, SECONDS_PER_MINUTE } from '../../../../core/src/shared/units.ts';
import type { PlanUsage } from '../provider-types.ts';
import type { RetryNotice, UsageWindow } from './types.ts';

/** Waits from here on read better in minutes. */
const MINUTES_LABEL_FROM_SECONDS = 90;

/** A rate_limit_event, as the panel shows it. The window closest to its limit is the one that matters. */
export function planUsage(rateLimitInfo: Record<string, unknown>): PlanUsage {
  const usageWindows = Object.entries((rateLimitInfo.unifiedWindows ?? {}) as Record<string, UsageWindow>).filter(
    ([, usageWindow]) => typeof usageWindow?.utilization === 'number',
  );
  const [windowName, mostUsedWindow] = usageWindows.sort(
    ([, firstWindow], [, secondWindow]) => (secondWindow.utilization as number) - (firstWindow.utilization as number),
  )[0] ?? [rateLimitInfo.rateLimitType, rateLimitInfo as UsageWindow];
  return {
    status: readText(rateLimitInfo.status) ?? 'unknown',
    ...(typeof windowName === 'string' ? { window: windowName } : {}),
    ...(typeof mostUsedWindow?.utilization === 'number' ? { used: mostUsedWindow.utilization } : {}),
    ...(typeof mostUsedWindow?.resetsAt === 'number' ? { resetsAt: mostUsedWindow.resetsAt } : {}),
    ...(rateLimitInfo.overageStatus === 'rejected' ? { credits: false } : {}),
  };
}

const formatDurationSeconds = (milliseconds: unknown): string | undefined => {
  if (typeof milliseconds !== 'number' || !Number.isFinite(milliseconds) || milliseconds < 0) return undefined;

  const roundedSeconds = Math.round(milliseconds / MS_PER_SECOND);
  return roundedSeconds >= MINUTES_LABEL_FROM_SECONDS
    ? `${Math.round(roundedSeconds / SECONDS_PER_MINUTE)} min`
    : `${roundedSeconds} s`;
};

const API_ERROR_MESSAGES: ReadonlyMap<string, string> = new Map([
  ['overloaded', "Anthropic's API is overloaded"],
  ['rate_limit', 'Your plan hit a rate limit'],
  [
    'authentication_failed',
    "Anthropic refused claude's login; if this keeps up, run claude in a terminal and sign in again",
  ],
]);

function apiErrorMessage(errorKind: string, retryEvent: Record<string, unknown>): string {
  const statusSuffix = typeof retryEvent.error_status === 'number' ? ` (${retryEvent.error_status})` : '';
  return API_ERROR_MESSAGES.get(errorKind) ?? `Anthropic's API returned an error${statusSuffix}`;
}

function noResponseMessage(waitedMs: unknown): string {
  const waited = formatDurationSeconds(waitedMs);
  return `Anthropic's API hasn't answered${waited ? ` for ${waited}` : ''}`;
}

/**
 * A system/api_retry event, as a line in the reply: claude is waiting on Anthropic's API and will
 * try again. Without it, a stalled API looks like a turn stuck on "Starting task". `kind` lets the
 * caller say each kind of trouble once instead of on every quick retry.
 */
export function retryNotice(retryEvent: Record<string, unknown>): RetryNotice {
  const noResponseDetails = retryEvent.no_response as { waited_ms?: unknown } | undefined;
  const errorKind = typeof retryEvent.error === 'string' ? retryEvent.error : 'unknown';
  const message = noResponseDetails
    ? noResponseMessage(noResponseDetails.waited_ms)
    : apiErrorMessage(errorKind, retryEvent);
  const retryDelay = formatDurationSeconds(retryEvent.retry_delay_ms);
  const attemptDescription =
    typeof retryEvent.attempt === 'number' && typeof retryEvent.max_retries === 'number'
      ? `, attempt ${retryEvent.attempt} of ${retryEvent.max_retries}`
      : '';
  return {
    kind: noResponseDetails ? 'no_response' : errorKind,
    message: `${message}. Retrying${retryDelay && retryDelay !== '0 s' ? ` in ${retryDelay}` : ''}${attemptDescription}.`,
  };
}

/**
 * The tokens one API call read (fresh input plus cache reads and writes), from an assistant
 * message's usage. That is the conversation's size at that call.
 */
export function contextTokensOf(message: unknown): { tokens: number; model?: string } | null {
  const { usage: rawUsage, model } = readRecord(message);
  const usage = readRecord(rawUsage);
  const tokens = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens']
    .map((key) => readFiniteNumber(usage[key]) ?? 0)
    .reduce((total, count) => total + count, 0);
  if (tokens <= 0) return null;

  return { tokens, ...(typeof model === 'string' ? { model } : {}) };
}

/** The model's context window from the result's modelUsage (e.g. 1,000,000 for Opus 5.5). */
export function contextWindowOf(modelUsage: unknown, model: string | undefined): number | undefined {
  const usageByModel = new Map(Object.entries(readRecord(modelUsage)));
  const onlyUsage = usageByModel.size === 1 ? [...usageByModel.values()][0] : undefined;
  const usage = (model ? usageByModel.get(model) : undefined) ?? onlyUsage;
  const contextWindow = readFiniteNumber(readRecord(usage).contextWindow);
  return contextWindow !== undefined && contextWindow > 0 ? contextWindow : undefined;
}
