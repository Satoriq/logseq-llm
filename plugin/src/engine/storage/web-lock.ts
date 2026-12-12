import type { ExclusiveLock } from '../../../../core/src/contracts/storage-port.ts';
import { PLUGIN_ENGINE_STORAGE_SCOPE, safeStoragePath } from './file-storage.ts';

export interface WebLockManagerLike {
  request<T>(name: string, options: { mode: 'exclusive' }, callback: () => Promise<T>): Promise<T>;
}

export type WebLocksNavigatorLike = {
  locks?: WebLockManagerLike;
};

function runtimeNavigator(): WebLocksNavigatorLike | undefined {
  return typeof navigator === 'undefined' ? undefined : (navigator as unknown as WebLocksNavigatorLike);
}

/**
 * Uses the browser's cross-window lock manager. There is deliberately no
 * per-tab fallback: FileStorage is read-modify-write, so a local-only mutex
 * would silently corrupt a chat if another Logseq window wrote it too.
 */
export class WebExclusiveLock implements ExclusiveLock {
  readonly #locks: WebLockManagerLike;
  readonly #prefix: string;

  constructor(locks: WebLockManagerLike, scope = PLUGIN_ENGINE_STORAGE_SCOPE) {
    if (!locks || typeof locks.request !== 'function') throw new Error('Web Locks are unavailable; plugin-engine state is disabled.');
    this.#locks = locks;
    this.#prefix = 'logseq-ai/' + safeStoragePath(scope, 'lock scope') + '/';
  }

  runExclusive<T>(name: string, operation: () => Promise<T>): Promise<T> {
    if (typeof operation !== 'function') return Promise.reject(new TypeError('exclusive lock operation must be a function'));
    let lockName: string;
    try {
      lockName = this.#prefix + safeStoragePath(name, 'engine lock name');
    } catch (error) {
      return Promise.reject(error);
    }
    return this.#locks.request(lockName, { mode: 'exclusive' }, async () => operation());
  }
}

export function createWebExclusiveLock(source: WebLocksNavigatorLike | undefined = runtimeNavigator()): WebExclusiveLock {
  if (!source?.locks) throw new Error('Web Locks are unavailable; plugin-engine state is disabled.');
  return new WebExclusiveLock(source.locks);
}
