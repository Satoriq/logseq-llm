import { toBytes } from '../../../../core/src/shared/units.ts';
import { warningLine } from './details.ts';
import type { WarningContext, Environment } from './details.ts';
import type { FileStorageLike } from '../../engine/storage/file-storage.ts';
import { createWebExclusiveLock } from '../../engine/storage/web-lock.ts';

export type { WarningContext } from './details.ts';
export const WARNING_FILE = 'warnings.jsonl';
// FileStorage replaces a whole file. Keep recent entries so repeated failures cannot grow writes indefinitely.
const LOG_BYTES = toBytes({ mebibytes: 1 });
type Storage = Pick<FileStorageLike, 'hasItem' | 'getItem' | 'setItem'>;

async function append(storage: Storage, line: string): Promise<void> {
  const previous = (await storage.hasItem(WARNING_FILE)) ? await storage.getItem(WARNING_FILE) : '';
  if (typeof previous !== 'string') throw new Error('Unreadable warning log');

  const combined = `${previous}${line}\n`;
  const tail = combined.slice(-LOG_BYTES);
  await storage.setItem(WARNING_FILE, tail.length === combined.length ? combined : tail.slice(tail.indexOf('\n') + 1));
}

export class WarningLog {
  readonly #storage: Storage;
  readonly #failed: () => void;
  #pending = Promise.resolve();
  #reported = false;
  constructor(storage: Storage, failed: () => void) {
    this.#storage = storage;
    this.#failed = failed;
  }
  reportFailure(): void {
    if (this.#reported) return;

    this.#reported = true;
    this.#failed();
  }
  record(line: string): Promise<void> {
    const save = () => append(this.#storage, line);
    this.#pending = this.#pending
      .then(() => (globalThis.navigator?.locks ? createWebExclusiveLock().runExclusive(WARNING_FILE, save) : save()))
      .catch(() => this.reportFailure());
    return this.#pending;
  }
  flush(): Promise<void> {
    return this.#pending;
  }
}
let active: WarningLog | undefined;
let environment: () => Environment = () => ({ settings: {} });
let bridge: string | undefined;

export function setWarningBridgeVersion(version: string): void {
  bridge = version;
}

export function startWarningLog(log: WarningLog, info: () => Environment): void {
  active = log;
  environment = info;
}

export function recordWarning(message: string, context: WarningContext): void {
  if (!active) return;

  try {
    void active.record(warningLine(message, context, { ...environment(), bridge }));
  } catch {
    active.reportFailure();
  }
}
