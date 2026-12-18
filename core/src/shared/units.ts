export const MS_PER_SECOND = 1_000;
export const SECONDS_PER_MINUTE = 60;
export const MINUTES_PER_HOUR = 60;
export const HOURS_PER_DAY = 24;
export const MS_PER_MINUTE = SECONDS_PER_MINUTE * MS_PER_SECOND;

export const BYTES_PER_KIB = 1_024;
export const BYTES_PER_MIB = BYTES_PER_KIB * BYTES_PER_KIB;

/** Turns a ratio into percent, and is the most a progress value can reach. */
export const PERCENT = 100;

export function toMilliseconds(duration: { minutes: number }): number {
  return duration.minutes * MS_PER_MINUTE;
}

export function toBytes(size: { mebibytes?: number; kibibytes?: number }): number {
  return (size.mebibytes ?? 0) * BYTES_PER_MIB + (size.kibibytes ?? 0) * BYTES_PER_KIB;
}
