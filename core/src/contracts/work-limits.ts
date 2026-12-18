/** Shared by the Logseq settings form and Bridge validation. Zero has a field-specific meaning. */
export const WORK_DEFAULTS = {
  apiToolRounds: 20,
  apiTimeMinutes: 0,
  stopAtApiTimeout: false,
  consultationWaitSeconds: 300,
  retryAttempts: 2,
  bridgeWaitSeconds: 20,
  graphWaitSeconds: 0,
  catalogWaitSeconds: 0,
  cliWindowTokens: 0,
  toolPercent: 5,
  attachedPercent: 25,
  cliMemoryWords: 0,
  memoryPercent: 5,
  contextItems: 0,
  queueSize: 0,
  resourceWarningGB: 10,
};

export type WorkLimits = typeof WORK_DEFAULTS;
export type LimitKey = keyof WorkLimits;
export const LIMIT_KEYS = Object.keys(WORK_DEFAULTS) as LimitKey[];
const DAY_MINUTES = 1440;
const MAX_TIMER_SECONDS = 2_147_483;
const PERCENT = 100;

function highest(key: LimitKey): number {
  if (key === 'apiTimeMinutes') return DAY_MINUTES;
  if (key.endsWith('Seconds')) return MAX_TIMER_SECONDS;
  if (key.endsWith('Percent')) return PERCENT;

  return Number.MAX_SAFE_INTEGER;
}

function numberSetting(key: LimitKey, value: unknown): number {
  const parsed = typeof value === 'string' && value.trim() ? Number(value) : value;
  const min = key === 'bridgeWaitSeconds' ? 1 : 0;

  if (typeof parsed !== 'number' || !Number.isSafeInteger(parsed) || parsed < min || parsed > highest(key)) {
    throw new Error(`${key} must be a whole number between ${min} and ${highest(key)}.`);
  }

  return parsed;
}

export function readWorkLimits(input: unknown): WorkLimits {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('Expected work limits.');

  const limits = { ...WORK_DEFAULTS };

  for (const key of LIMIT_KEYS) {
    const value: unknown = (input as Record<string, unknown>)[key];
    if (value === undefined) continue;
    if (key === 'stopAtApiTimeout') {
      if (typeof value !== 'boolean') throw new Error('Choose whether to stop at the API timeout.');

      limits[key] = value;
    } else limits[key] = numberSetting(key, value);
  }

  if (limits.attachedPercent + limits.memoryPercent >= PERCENT) {
    throw new Error('Attached notes and memory must leave some of the context window for the conversation.');
  }

  return limits;
}
