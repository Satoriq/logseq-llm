/** How much of your plan's limit is used, in plain words (the bridge sends what claude reports). */

export type Usage = { status: string; window?: string; used?: number; resetsAt?: number; credits?: boolean };

const WINDOW_NAME: Record<string, string> = { five_hour: '5-hour', seven_day: 'weekly' };

function resetTime(seconds: number, now: Date): string {
  const when = new Date(seconds * 1000);
  const time = when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return when.toDateString() === now.toDateString() ? time : `${when.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

/** Null when there's nothing to tell you. */
export function usageText(u: Usage, now = new Date()): string | null {
  if (u.status === 'allowed') return null;
  const limit = `${u.window ? `${WINDOW_NAME[u.window] ?? u.window} ` : ''}Claude limit`;
  const resets = u.resetsAt ? ` · resets ${resetTime(u.resetsAt, now)}` : '';
  if (u.status === 'rejected') return `You've reached your ${limit}${resets}`;
  return u.used === undefined ? `You're close to your ${limit}${resets}` : `${Math.round(u.used * 100)}% of your ${limit} used${resets}`;
}
