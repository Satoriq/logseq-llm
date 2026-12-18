import type { KeyValueStore } from '../../../../core/src/contracts/storage-port.ts';

/** The first plugin-engine state format. Bump the scope for an incompatible migration. */
export const PLUGIN_ENGINE_STORAGE_SCOPE = 'engine-v1';

/** The narrow FileStorage surface used by the engine; it stays easy to fake in tests. */
export interface FileStorageLike {
  getItem(key: string): Promise<unknown>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  hasItem(key: string): Promise<boolean>;
  allKeys(): Promise<string[]>;
}

const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function safeStoragePath(value: string, label: string): string {
  if (
    typeof value !== 'string' ||
    value === '' ||
    value.startsWith('/') ||
    value.endsWith('/') ||
    value.includes('\\') ||
    value.includes('//') ||
    value.split('/').some((segment) => !SAFE_SEGMENT.test(segment) || segment === '.' || segment === '..')
  ) {
    throw new Error(`${label} must be a safe relative storage path`);
  }

  return value;
}

/**
 * Namespaces engine state within Logseq FileStorage and refuses paths that
 * could collide with unrelated plugin-owned settings. It does not provide a
 * transaction or append primitive; callers needing one must also use a lock.
 */
export class ScopedFileStorage implements KeyValueStore {
  readonly #storage: FileStorageLike;
  readonly #prefix: string;

  constructor(storage: FileStorageLike, scope = PLUGIN_ENGINE_STORAGE_SCOPE) {
    this.#storage = storage;
    this.#prefix = `${safeStoragePath(scope, 'storage scope')}/`;
  }

  async getItem(key: string): Promise<string | undefined> {
    const storageKey = this.#key(key);
    // The DB host rejects a missing `read-plugin-storage-file` request rather
    // than resolving `undefined`, despite FileStorage's declared async-storage
    // contract. Ask its paired existence endpoint first so a missing optional
    // engine record remains an ordinary, fail-closed absence.
    const exists = await this.#storage.hasItem(storageKey);
    if (exists === false) return undefined;
    if (exists !== true) throw new Error('Logseq FileStorage returned a non-boolean engine existence result');

    const value = await this.#storage.getItem(storageKey);
    if (value === undefined || value === null) return undefined;
    if (typeof value !== 'string') throw new Error('Logseq FileStorage returned a non-text engine value');

    return value;
  }

  async setItem(key: string, value: string): Promise<void> {
    if (typeof value !== 'string') throw new TypeError('engine storage values must be text');

    await this.#storage.setItem(this.#key(key), value);
  }

  removeItem(key: string): Promise<void> {
    return this.#storage.removeItem(this.#key(key));
  }

  hasItem(key: string): Promise<boolean> {
    return this.#storage.hasItem(this.#key(key));
  }

  async allKeys(): Promise<string[]> {
    const keys = await this.#storage.allKeys();
    return keys
      .filter((key) => typeof key === 'string' && key.startsWith(this.#prefix))
      .map((key) => key.slice(this.#prefix.length))
      .filter((key) => {
        try {
          safeStoragePath(key, 'stored engine key');
          return true;
        } catch {
          return false;
        }
      })
      .sort((first, second) => first.localeCompare(second));
  }

  #key(key: string): string {
    return this.#prefix + safeStoragePath(key, 'engine storage key');
  }
}
