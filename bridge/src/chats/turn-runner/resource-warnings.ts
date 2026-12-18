import { opendir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import type { RunningTurn } from './types.ts';

const GB = 1_000_000_000;
const CHECK_MS = 60_000;

async function diskUsage(dir: string): Promise<number> {
  let bytes = 0;
  const files = await opendir(dir);

  for await (const file of files) {
    if (file.isFile()) bytes += (await stat(join(dir, file.name)).catch(() => null))?.size ?? 0;
  }

  return bytes;
}

/** Share a single disk scan across concurrent turns. Never silently purge a chat. */
export class ResourceWarnings {
  #disk?: Promise<number>;
  #checkedAt = 0;

  watch(dir: string, turn: RunningTurn): () => void {
    const threshold = turn.limits.resourceWarningGB;
    if (!threshold) return () => {};

    const warned = new Set<string>();
    let closed = false;

    const warn = (area: string, bytes: number): void => {
      if (closed || warned.has(area) || bytes < threshold * GB) return;

      warned.add(area);
      const message = `Resource warning. ${area} reached ${threshold} GB. Work continues. Review usage in Settings or remove unneeded chats.`;
      turn.events.append(BRIDGE_EVENT.notice, { message, code: 'resource.pressure' }, turn.turnId);
    };

    const check = (): void => {
      warn('Bridge RAM', process.memoryUsage.rss());

      if (!this.#disk || Date.now() - this.#checkedAt >= CHECK_MS) {
        this.#checkedAt = Date.now();
        this.#disk = diskUsage(dir).catch(() => 0);
      }

      void this.#disk.then((bytes) => warn('Chat storage', bytes));
    };

    check();
    const timer = setInterval(check, CHECK_MS);
    timer.unref();

    return () => {
      closed = true;
      clearInterval(timer);
    };
  }
}
