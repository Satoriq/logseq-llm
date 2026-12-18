import { MS_PER_SECOND, toMilliseconds } from '../../../../core/src/shared/units.ts';

/** How long a Bridge call may take before the panel gives up on it. */
export const BRIDGE_REQUEST_TIMEOUT_MS = 20_000;

export const COMPACT_TIMEOUT_MS = toMilliseconds({ minutes: 10 });

export const EVENT_STREAM = {
  dataPrefix: 'data: ',
  longPollSeconds: 25,
  /** Longer than the poll itself, so the Bridge ends it first. */
  longPollTimeoutMs: 35_000,
  firstRetryDelayMs: MS_PER_SECOND,
  maxRetryDelayMs: 10_000,
} as const;
