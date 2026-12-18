import { randomUUID } from 'node:crypto';
import type { TurnRequest } from '../provider-types.ts';

type RunScheduled = (
  chatId: string,
  sessionId: string,
  prompt: string,
  model: string,
  effort: TurnRequest['effort'],
) => Promise<boolean | 'busy'>;
type Job = { chatId: string; sessionId: string; description: string; timer: NodeJS.Timeout };

// Local wall-clock time. Support lists, ranges and steps without evaluating user code.
export function cronMatcher(expression: string) {
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5 || expression.length > 120) throw new Error('Invalid schedule');
  const allowed = [59, 23, 31, 12, 7].map((max, i) => {
    const min = i === 2 || i === 3 ? 1 : 0;
    const values = new Set<number>();
    for (const part of fields[i]!.split(',')) {
      const m = /^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/.exec(part);
      if (!m || (m[1] === '*' && m[2])) throw new Error('Invalid field');
      const start = m[1] === '*' ? min : Number(m[1]);
      const end = m[2] ? Number(m[2]) : m[1] === '*' || m[3] ? max : start;
      const step = Number(m[3] ?? 1);
      if (start < min || end > max || end < start || step < 1 || step > max + 1) throw new Error('Invalid range');
      for (let n = start; n <= end; n += step) values.add(i === 4 && n === 7 ? 0 : n);
    }
    return values;
  });
  return (date: Date) => {
    const [minute, hour, day, month, weekday] = [
      date.getMinutes(),
      date.getHours(),
      date.getDate(),
      date.getMonth() + 1,
      date.getDay(),
    ].map((n, i) => allowed[i]!.has(n));
    return !!(minute && hour && month && (fields[2] === '*' || fields[4] === '*' ? day && weekday : day || weekday));
  };
}

export class ChatSchedules {
  readonly #jobs = new Map<string, Job>();
  readonly #run: RunScheduled;
  constructor(run: RunScheduled) {
    this.#run = run;
  }
  retain(keep: (id: string) => boolean) {
    for (const [id, job] of this.#jobs) if (!keep(job.chatId)) this.remove(job.chatId, job.sessionId, id);
  }
  clear() {
    for (const job of this.#jobs.values()) clearTimeout(job.timer);
    this.#jobs.clear();
  }
  list(chatId: string, sessionId: string) {
    return [...this.#jobs]
      .filter(([, job]) => job.chatId === chatId && job.sessionId === sessionId)
      .map(([id, job]) => ({ id, description: job.description }));
  }
  remove(chatId: string, sessionId: string, id: string) {
    const job = this.#jobs.get(id);
    if (!job || job.chatId !== chatId || job.sessionId !== sessionId) return false;
    clearTimeout(job.timer);
    this.#jobs.delete(id);
    return true;
  }
  add(
    { chatId, model, effort }: TurnRequest,
    sessionId: string,
    prompt: string,
    description: string,
    when: number | ((date: Date) => boolean),
    repeat: boolean,
  ) {
    const id = randomUUID();
    const next = () => (typeof when === 'number' ? when * 1000 : 60000 - (Date.now() % 60000));
    let pending = false;
    const tick = async () => {
      const job = this.#jobs.get(id);
      if (!job) return;
      if (pending || typeof when === 'number' || when(new Date())) {
        const keep = await this.#run(chatId, sessionId, prompt, model, effort).catch(() => false);
        pending = keep === 'busy';
        if (!keep || (!repeat && !pending)) this.#jobs.delete(id);
      }
      if (this.#jobs.has(id)) job.timer = setTimeout(tick, pending ? 15000 : next()).unref();
    };
    this.#jobs.set(id, { chatId, sessionId, description, timer: setTimeout(tick, next()).unref() });
    return id;
  }
}
