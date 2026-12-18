import { cleanSystemRules } from '../../../../core/src/prompts/rule-overrides.ts';
import type { ExclusiveLock, KeyValueStore } from '../../../../core/src/contracts/storage-port.ts';
import { isRecord } from '../../../../core/src/shared/guards.ts';
import { createWebExclusiveLock, ScopedFileStorage } from '../storage/index.ts';
import type { FileStorageLike, WebLocksNavigatorLike } from '../storage/index.ts';
import { PLUGIN_ENGINE_RULE_OVERRIDE_VERSION } from './types.ts';
import type { PluginEngineRuleOverride, PluginEngineRuleOverrideStoreOptions } from './types.ts';
import { toBytes } from '../../../../core/src/shared/units.ts';

export { PLUGIN_ENGINE_RULE_OVERRIDE_VERSION } from './types.ts';
export type { PluginEngineRuleOverride, PluginEngineRuleOverrideStoreOptions } from './types.ts';

/** One user-authored prompt override below engine-v1/, never a copied Bridge built-in prompt. */
export const PLUGIN_ENGINE_RULE_OVERRIDE_STORAGE_KEY = 'instructions/rules.json';
/** One lock covers read/replace/removal across Logseq windows. */
export const PLUGIN_ENGINE_RULE_OVERRIDE_LOCK_NAME = 'prompt-rules';
export const MAX_PLUGIN_ENGINE_RULE_OVERRIDE_SNAPSHOT_BYTES = toBytes({ kibibytes: 128 });

const encoder = new TextEncoder();

function rulesError(detail: string): Error {
  return new Error(`invalid plugin engine rule override: ${detail}`);
}

function assertRules(condition: unknown, detail: string): asserts condition {
  if (!condition) throw rulesError(detail);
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
  if (!isTimestamp(value)) throw new Error('plugin engine rule-override clock returned an invalid timestamp');

  return value;
}

function normalizeSnapshot(raw: unknown): PluginEngineRuleOverride {
  assertRules(isRecord(raw) && hasExactKeys(raw, ['version', 'text', 'updatedAt']), 'record has an unsupported shape');
  assertRules(raw.version === PLUGIN_ENGINE_RULE_OVERRIDE_VERSION, 'record version is unsupported');
  assertRules(isTimestamp(raw.updatedAt), 'record updatedAt is invalid');
  let text: string;

  try {
    text = cleanSystemRules(raw.text);
  } catch {
    throw rulesError('record text is invalid');
  }

  assertRules(text !== '', 'record text is empty');
  assertRules(text === raw.text, 'record text is not normalized');
  return { version: PLUGIN_ENGINE_RULE_OVERRIDE_VERSION, text, updatedAt: raw.updatedAt };
}

function parseSnapshot(serialized: string): PluginEngineRuleOverride {
  if (byteLength(serialized) > MAX_PLUGIN_ENGINE_RULE_OVERRIDE_SNAPSHOT_BYTES) throw rulesError('record is too large');

  let parsed: unknown;

  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw rulesError('record is not valid JSON');
  }

  return normalizeSnapshot(parsed);
}

function serializeSnapshot(snapshot: PluginEngineRuleOverride): string {
  const serialized = `${JSON.stringify(snapshot)}\n`;

  if (byteLength(serialized) > MAX_PLUGIN_ENGINE_RULE_OVERRIDE_SNAPSHOT_BYTES) {
    throw new Error('plugin engine rule-override record is too large');
  }

  return serialized;
}

function cloneSnapshot(snapshot: PluginEngineRuleOverride): PluginEngineRuleOverride {
  return { version: PLUGIN_ENGINE_RULE_OVERRIDE_VERSION, text: snapshot.text, updatedAt: snapshot.updatedAt };
}

/**
 * Durable custom prompt rules for a future explicit plugin-engine settings
 * flow. Absence always means the caller-supplied built-in prompt rather than
 * a copied Bridge default.
 */
export class PluginEngineRuleOverrideStore {
  readonly #storage: KeyValueStore;
  readonly #lock: ExclusiveLock;
  readonly #now: () => number;

  constructor(options: PluginEngineRuleOverrideStoreOptions) {
    this.#storage = options.storage;
    this.#lock = options.lock;
    this.#now = options.now ?? Date.now;
  }

  async read(): Promise<PluginEngineRuleOverride | null> {
    return this.#lock.runExclusive(PLUGIN_ENGINE_RULE_OVERRIDE_LOCK_NAME, async () => {
      const serialized = await this.#storage.getItem(PLUGIN_ENGINE_RULE_OVERRIDE_STORAGE_KEY);
      if (serialized === undefined) return null;
      if (typeof serialized !== 'string') throw rulesError('record is not text');

      return cloneSnapshot(parseSnapshot(serialized));
    });
  }

  /** `null` explicitly restores the caller-supplied built-in rules; blank text is invalid. */
  async save(raw: unknown): Promise<PluginEngineRuleOverride | null> {
    if (raw === null) {
      await this.remove();
      return null;
    }

    const text = cleanSystemRules(raw);
    if (text === '') throw new Error('plugin engine rule override cannot be empty; use null to restore built-in rules');

    return this.#lock.runExclusive(PLUGIN_ENGINE_RULE_OVERRIDE_LOCK_NAME, async () => {
      const snapshot: PluginEngineRuleOverride = {
        version: PLUGIN_ENGINE_RULE_OVERRIDE_VERSION,
        text,
        updatedAt: timestampFrom(this.#now),
      };
      await this.#storage.setItem(PLUGIN_ENGINE_RULE_OVERRIDE_STORAGE_KEY, serializeSnapshot(snapshot));
      return cloneSnapshot(snapshot);
    });
  }

  /** Explicit reset/import rollback; no broad storage clear is exposed. */
  async remove(): Promise<void> {
    await this.#lock.runExclusive(PLUGIN_ENGINE_RULE_OVERRIDE_LOCK_NAME, async () => {
      await this.#storage.removeItem(PLUGIN_ENGINE_RULE_OVERRIDE_STORAGE_KEY);
    });
  }

  /** Chooses a validated explicit override or the caller-owned current built-in prompt. */
  async basePrompt(builtIn: string): Promise<string> {
    if (typeof builtIn !== 'string' || builtIn.trim() === '') {
      throw new Error('plugin engine rule override requires a non-empty built-in prompt');
    }

    return (await this.read())?.text ?? builtIn;
  }
}

/** The only intended production constructor: scoped FileStorage plus real browser Web Locks. */
export function createPluginEngineRuleOverrideStore(
  storage: FileStorageLike,
  locks?: WebLocksNavigatorLike,
): PluginEngineRuleOverrideStore {
  return new PluginEngineRuleOverrideStore({
    storage: new ScopedFileStorage(storage),
    lock: createWebExclusiveLock(locks),
  });
}
