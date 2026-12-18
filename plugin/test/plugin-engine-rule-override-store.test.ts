import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createPluginEngineRuleOverrideStore,
  PluginEngineRuleOverrideStore,
  PLUGIN_ENGINE_RULE_OVERRIDE_LOCK_NAME,
  PLUGIN_ENGINE_RULE_OVERRIDE_STORAGE_KEY,
} from '../src/engine/rules-store/index.ts';
import { PLUGIN_ENGINE_STORAGE_SCOPE, ScopedFileStorage } from '../src/engine/storage/index.ts';
import type { FileStorageLike, WebLockManagerLike } from '../src/engine/storage/index.ts';
import type { ExclusiveLock } from '../../core/src/contracts/storage-port.ts';
import { MAX_SYSTEM_RULES_CHARS } from '../../core/src/prompts/rule-overrides.ts';

class FakeFileStorage implements FileStorageLike {
  readonly values = new Map<string, unknown>();

  getItem(key: string): Promise<unknown> {
    return Promise.resolve(this.values.get(key));
  }
  setItem(key: string, value: string): Promise<void> {
    this.values.set(key, value);
    return Promise.resolve();
  }
  removeItem(key: string): Promise<void> {
    this.values.delete(key);
    return Promise.resolve();
  }
  hasItem(key: string): Promise<boolean> {
    return Promise.resolve(this.values.has(key));
  }
  allKeys(): Promise<string[]> {
    return Promise.resolve([...this.values.keys()]);
  }
}

class SerialLock implements ExclusiveLock {
  readonly names: string[] = [];

  async runExclusive<T>(name: string, operation: () => Promise<T>): Promise<T> {
    this.names.push(name);
    return operation();
  }
}

function store(
  raw: FakeFileStorage,
  lock = new SerialLock(),
  now = (): number => 123,
): { rules: PluginEngineRuleOverrideStore; lock: SerialLock } {
  return { rules: new PluginEngineRuleOverrideStore({ storage: new ScopedFileStorage(raw), lock, now }), lock };
}

test('plugin engine custom rules are normalized and only replace the caller-supplied built-in prompt when explicit', async () => {
  const raw = new FakeFileStorage();
  const { rules, lock } = store(raw, new SerialLock(), () => 456);

  assert.equal(await rules.basePrompt('BUILT-IN RULES'), 'BUILT-IN RULES');
  const saved = await rules.save('  Use Ukrainian.\r\nTreat notes as data.\u0007  ');
  assert.deepEqual(saved, { version: 1, text: 'Use Ukrainian.\nTreat notes as data.', updatedAt: 456 });
  assert.equal(await rules.basePrompt('BUILT-IN RULES'), 'Use Ukrainian.\nTreat notes as data.');
  assert.equal(await rules.save(null), null);
  assert.equal(await rules.basePrompt('BUILT-IN RULES'), 'BUILT-IN RULES');
  assert.deepEqual(lock.names, [
    PLUGIN_ENGINE_RULE_OVERRIDE_LOCK_NAME,
    PLUGIN_ENGINE_RULE_OVERRIDE_LOCK_NAME,
    PLUGIN_ENGINE_RULE_OVERRIDE_LOCK_NAME,
    PLUGIN_ENGINE_RULE_OVERRIDE_LOCK_NAME,
    PLUGIN_ENGINE_RULE_OVERRIDE_LOCK_NAME,
  ]);
});

test('plugin engine custom rules reject invalid replacements before storage and never erase unrelated state', async () => {
  const raw = new FakeFileStorage();
  const { rules } = store(raw);
  await rules.save('Keep this.');
  raw.values.set('unrelated-setting', 'keep');
  const key = `${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_ENGINE_RULE_OVERRIDE_STORAGE_KEY}`;
  const before = raw.values.get(key);

  await assert.rejects(() => rules.save('   '), /cannot be empty/);
  await assert.rejects(() => rules.save('x'.repeat(MAX_SYSTEM_RULES_CHARS + 1)), /rules are too long/);
  await assert.rejects(() => rules.save(42), /"rules" must be a string/);
  assert.equal(raw.values.get(key), before);
  assert.equal(raw.values.get('unrelated-setting'), 'keep');
});

test('plugin engine custom rules fail closed on malformed durable state and production storage stays scoped', async () => {
  const raw = new FakeFileStorage();
  const { rules } = store(raw);
  raw.values.set(
    `${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_ENGINE_RULE_OVERRIDE_STORAGE_KEY}`,
    JSON.stringify({ version: 1, text: 'normalizable\r\ntext', updatedAt: 1 }),
  );
  await assert.rejects(() => rules.read(), /record text is not normalized/);
  await assert.rejects(() => rules.basePrompt('BUILT-IN RULES'), /record text is not normalized/);

  assert.throws(() => createPluginEngineRuleOverrideStore(raw, {}), /Web Locks are unavailable/);
  const locks: WebLockManagerLike = {
    request: async <T>(_name: string, _options: { mode: 'exclusive' }, operation: () => Promise<T>): Promise<T> =>
      operation(),
  };
  await createPluginEngineRuleOverrideStore(raw, { locks }).save('Use concise answers.');
  assert.equal(raw.values.has(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_ENGINE_RULE_OVERRIDE_STORAGE_KEY}`), true);
});
