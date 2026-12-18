import {
  cleanUserInstructions,
  systemPromptWithUserInstructions,
} from '../../../../core/src/prompts/user-instructions.ts';
import { isRecord } from '../../../../core/src/shared/guards.ts';
import type { ExclusiveLock, KeyValueStore } from '../../../../core/src/contracts/storage-port.ts';
import { createWebExclusiveLock, ScopedFileStorage } from '../storage/index.ts';
import type { FileStorageLike, WebLocksNavigatorLike } from '../storage/index.ts';
import { PLUGIN_ENGINE_USER_INSTRUCTIONS_VERSION } from './types.ts';
import type { PluginEngineUserInstructions, PluginEngineUserInstructionsStoreOptions } from './types.ts';
import { toBytes } from '../../../../core/src/shared/units.ts';

export { PLUGIN_ENGINE_USER_INSTRUCTIONS_VERSION } from './types.ts';
export type { PluginEngineUserInstructions, PluginEngineUserInstructionsStoreOptions } from './types.ts';

/** One user-authored instruction snapshot below engine-v1/, never Logseq settings. */
export const PLUGIN_ENGINE_USER_INSTRUCTIONS_STORAGE_KEY = 'instructions/user.json';
/** One lock covers read/replace/removal across Logseq windows. */
export const PLUGIN_ENGINE_USER_INSTRUCTIONS_LOCK_NAME = 'user-instructions';
export const MAX_PLUGIN_ENGINE_USER_INSTRUCTIONS_SNAPSHOT_BYTES = toBytes({ kibibytes: 64 });

const encoder = new TextEncoder();

function instructionsError(detail: string): Error {
  return new Error(`invalid plugin engine user instructions: ${detail}`);
}

function assertInstructions(condition: unknown, detail: string): asserts condition {
  if (!condition) throw instructionsError(detail);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && keys.every((key) => expected.includes(key));
}

function byteLength(value: string): number {
  return encoder.encode(value).byteLength;
}

function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function timestampFrom(clock: () => number): number {
  const value = clock();
  if (!isTimestamp(value)) throw new Error('plugin engine user-instructions clock returned an invalid timestamp');

  return value;
}

function normalizeSnapshot(raw: unknown): PluginEngineUserInstructions {
  assertInstructions(
    isRecord(raw) && hasExactKeys(raw, ['version', 'text', 'updatedAt']),
    'record has an unsupported shape',
  );
  assertInstructions(raw.version === PLUGIN_ENGINE_USER_INSTRUCTIONS_VERSION, 'record version is unsupported');
  assertInstructions(isTimestamp(raw.updatedAt), 'record updatedAt is invalid');
  let text: string;

  try {
    text = cleanUserInstructions(raw.text);
  } catch {
    throw instructionsError('record text is invalid');
  }

  assertInstructions(text !== '', 'record text is empty');
  assertInstructions(text === raw.text, 'record text is not normalized');
  return { version: PLUGIN_ENGINE_USER_INSTRUCTIONS_VERSION, text, updatedAt: raw.updatedAt };
}

function parseSnapshot(serialized: string): PluginEngineUserInstructions {
  if (byteLength(serialized) > MAX_PLUGIN_ENGINE_USER_INSTRUCTIONS_SNAPSHOT_BYTES) {
    throw instructionsError('record is too large');
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw instructionsError('record is not valid JSON');
  }

  return normalizeSnapshot(parsed);
}

function serializeSnapshot(snapshot: PluginEngineUserInstructions): string {
  const serialized = `${JSON.stringify(snapshot)}\n`;

  if (byteLength(serialized) > MAX_PLUGIN_ENGINE_USER_INSTRUCTIONS_SNAPSHOT_BYTES) {
    throw new Error('plugin engine user-instructions record is too large');
  }

  return serialized;
}

function cloneSnapshot(snapshot: PluginEngineUserInstructions): PluginEngineUserInstructions {
  return { version: PLUGIN_ENGINE_USER_INSTRUCTIONS_VERSION, text: snapshot.text, updatedAt: snapshot.updatedAt };
}

/**
 * Durable custom instructions for a future explicit plugin-engine settings
 * flow. The plugin entry does not construct this store: it never reads Bridge
 * files, Logseq settings, graph data or a model prompt on its own.
 */
export class PluginEngineUserInstructionsStore {
  readonly #storage: KeyValueStore;
  readonly #lock: ExclusiveLock;
  readonly #now: () => number;

  constructor(options: PluginEngineUserInstructionsStoreOptions) {
    this.#storage = options.storage;
    this.#lock = options.lock;
    this.#now = options.now ?? Date.now;
  }

  /** Absence stays distinct from an invented default or an empty persisted record. */
  async read(): Promise<PluginEngineUserInstructions | null> {
    return this.#lock.runExclusive(PLUGIN_ENGINE_USER_INSTRUCTIONS_LOCK_NAME, async () => {
      const serialized = await this.#storage.getItem(PLUGIN_ENGINE_USER_INSTRUCTIONS_STORAGE_KEY);
      if (serialized === undefined) return null;
      if (typeof serialized !== 'string') throw instructionsError('record is not text');

      return cloneSnapshot(parseSnapshot(serialized));
    });
  }

  /**
   * Saves one complete normalized value. Empty normalized input explicitly
   * removes only this state, matching the existing Bridge semantics.
   */
  async save(raw: unknown): Promise<PluginEngineUserInstructions | null> {
    const text = cleanUserInstructions(raw);
    return this.#lock.runExclusive(PLUGIN_ENGINE_USER_INSTRUCTIONS_LOCK_NAME, async () => {
      if (text === '') {
        await this.#storage.removeItem(PLUGIN_ENGINE_USER_INSTRUCTIONS_STORAGE_KEY);
        return null;
      }

      const snapshot: PluginEngineUserInstructions = {
        version: PLUGIN_ENGINE_USER_INSTRUCTIONS_VERSION,
        text,
        updatedAt: timestampFrom(this.#now),
      };
      await this.#storage.setItem(PLUGIN_ENGINE_USER_INSTRUCTIONS_STORAGE_KEY, serializeSnapshot(snapshot));
      return cloneSnapshot(snapshot);
    });
  }

  /** Explicit future reset/import rollback; no broad storage clear is exposed. */
  async remove(): Promise<void> {
    await this.#lock.runExclusive(PLUGIN_ENGINE_USER_INSTRUCTIONS_LOCK_NAME, async () => {
      await this.#storage.removeItem(PLUGIN_ENGINE_USER_INSTRUCTIONS_STORAGE_KEY);
    });
  }

  /** Builds text only from an explicit built-in prompt and the validated snapshot. */
  async systemPrompt(base: string, memory = ''): Promise<string> {
    return systemPromptWithUserInstructions(base, (await this.read())?.text ?? '', memory);
  }
}

/** The only intended production constructor: scoped FileStorage plus real browser Web Locks. */
export function createPluginEngineUserInstructionsStore(
  storage: FileStorageLike,
  locks?: WebLocksNavigatorLike,
): PluginEngineUserInstructionsStore {
  return new PluginEngineUserInstructionsStore({
    storage: new ScopedFileStorage(storage),
    lock: createWebExclusiveLock(locks),
  });
}
