/**
 * Portable lowest-common-denominator durable storage.
 *
 * Logseq FileStorage is key/value only: it does not provide append or
 * transactions. State needing read-modify-write semantics must also receive an
 * ExclusiveLock, use immutable records, or remain in the Companion.
 */
export interface KeyValueStore {
  getItem(key: string): Promise<string | undefined>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  hasItem(key: string): Promise<boolean>;
  allKeys(): Promise<string[]>;
}

export interface ExclusiveLock {
  runExclusive<T>(name: string, operation: () => Promise<T>): Promise<T>;
}
