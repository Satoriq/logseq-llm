import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createPluginEngineAuditStore,
  MAX_PLUGIN_ENGINE_AUDIT_UUIDS,
  PluginEngineAuditStore,
  PLUGIN_ENGINE_AUDIT_LOG_LOCK_NAME,
  PLUGIN_ENGINE_AUDIT_LOG_STORAGE_KEY,
} from '../src/engine/audit-store/index.ts';
import { PLUGIN_ENGINE_STORAGE_SCOPE, ScopedFileStorage } from '../src/engine/storage/index.ts';
import type { FileStorageLike, WebLockManagerLike } from '../src/engine/storage/index.ts';
import type { ExclusiveLock } from '../../core/src/contracts/storage-port.ts';

const CHAT_A = '00000000-0000-4000-8000-0000000000a1';
const CHAT_B = '00000000-0000-4000-8000-0000000000a2';
const TURN_A = '00000000-0000-4000-8000-0000000000b1';
const PAGE_A = '00000000-0000-4000-8000-0000000000c1';
const PAGE_B = '00000000-0000-4000-8000-0000000000c2';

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

function clock(...values: number[]): () => number {
  let index = 0;
  return () => {
    const value = values[index];
    index += 1;
    if (value === undefined) throw new Error('test ran out of timestamps');
    return value;
  };
}

function store(
  raw: FakeFileStorage,
  lock = new SerialLock(),
  now = clock(100, 200, 300),
): { audit: PluginEngineAuditStore; lock: SerialLock } {
  return { audit: new PluginEngineAuditStore({ storage: new ScopedFileStorage(raw), lock, now }), lock };
}

test('plugin engine audit records only normalized content-free receipts below its own scope', async () => {
  const raw = new FakeFileStorage();
  const { audit, lock } = store(raw);
  await audit.record({
    kind: 'tool',
    chatId: CHAT_A,
    turnId: TURN_A,
    provider: 'ollama',
    model: 'gemma4:12b',
    locality: 'local',
    tool: 'get_page',
    sentUuids: [PAGE_A],
    hiddenCount: 2,
    web: false,
  });
  await audit.record({ kind: 'turn.end', chatId: CHAT_A, turnId: TURN_A, outcome: 'completed' });

  assert.deepEqual(await audit.list(), [
    {
      version: 1,
      recordedAt: 100,
      kind: 'tool',
      chatId: CHAT_A,
      turnId: TURN_A,
      provider: 'ollama',
      model: 'gemma4:12b',
      locality: 'local',
      tool: 'get_page',
      sentUuids: [PAGE_A],
      hiddenCount: 2,
      web: false,
    },
    { version: 1, recordedAt: 200, kind: 'turn.end', chatId: CHAT_A, turnId: TURN_A, outcome: 'completed' },
  ]);
  const key = `${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_ENGINE_AUDIT_LOG_STORAGE_KEY}`;
  assert.equal(raw.values.has(key), true);
  assert.equal(
    [...raw.values.keys()].every((storedKey) => storedKey === key),
    true,
  );
  assert.deepEqual(lock.names, [
    PLUGIN_ENGINE_AUDIT_LOG_LOCK_NAME,
    PLUGIN_ENGINE_AUDIT_LOG_LOCK_NAME,
    PLUGIN_ENGINE_AUDIT_LOG_LOCK_NAME,
  ]);

  const listed = await audit.list();
  listed[0]?.sentUuids?.push(PAGE_B);
  assert.deepEqual((await audit.list())[0]?.sentUuids, [PAGE_A]);
});

test('plugin engine audit rejects malformed, oversized, and content-shaped receipts before storage', async () => {
  const raw = new FakeFileStorage();
  const { audit, lock } = store(raw);
  await assert.rejects(
    () =>
      audit.record({ kind: 'tool', chatId: CHAT_A, tool: 'get_page', text: 'a private note' } as unknown as Parameters<
        typeof audit.record
      >[0]),
    /unsupported field "text"/,
  );
  await assert.rejects(
    () => audit.record({ kind: 'tool', chatId: CHAT_A, outcome: 'a\nprivate note' }),
    /outcome is not single-line ASCII metadata/,
  );
  await assert.rejects(
    () =>
      audit.record({
        kind: 'tool',
        chatId: CHAT_A,
        sentUuids: Array.from({ length: MAX_PLUGIN_ENGINE_AUDIT_UUIDS + 1 }, () => PAGE_A),
      }),
    /sentUuids has too many UUIDs/,
  );
  assert.equal(raw.values.size, 0);
  assert.deepEqual(lock.names, []);
});

test('plugin engine audit fails closed on malformed stored state instead of repairing or importing it', async () => {
  const raw = new FakeFileStorage();
  const { audit } = store(raw);
  raw.values.set(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_ENGINE_AUDIT_LOG_STORAGE_KEY}`, '{not json}\n');
  await assert.rejects(() => audit.list(), /invalid plugin engine audit log: record 1 is not valid JSON/);
  await assert.rejects(
    () => audit.record({ kind: 'tool', chatId: CHAT_A, tool: 'get_page' }),
    /invalid plugin engine audit log: record 1 is not valid JSON/,
  );
});

test('forget removes only one chat and strips its trace from a torn line', async () => {
  const raw = new FakeFileStorage();
  const { audit } = store(raw);
  await audit.record({ kind: 'tool', chatId: CHAT_A, tool: 'get_page', sentUuids: [PAGE_A] });
  await audit.record({ kind: 'settings', chatId: CHAT_B, tool: 'privacy', outcome: 'on' });
  const key = `${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_ENGINE_AUDIT_LOG_STORAGE_KEY}`;
  raw.values.set(key, `${String(raw.values.get(key))}torn receipt for ${CHAT_A}\n`);
  raw.values.set('unrelated-setting', 'keep');

  await audit.forget(CHAT_A);
  assert.deepEqual(await audit.list(), [
    { version: 1, recordedAt: 200, kind: 'settings', chatId: CHAT_B, tool: 'privacy', outcome: 'on' },
  ]);
  assert.equal(String(raw.values.get(key)).includes(CHAT_A), false);
  assert.equal(raw.values.get('unrelated-setting'), 'keep');
  await audit.forget(CHAT_B);
  assert.equal(raw.values.has(key), false);
});

test('forget removes a deleted chat identifier even when another valid receipt names it', async () => {
  const raw = new FakeFileStorage();
  const { audit } = store(raw);
  await audit.record({ kind: 'settings', chatId: CHAT_B, tool: 'privacy', outcome: `removed references to ${CHAT_A}` });
  await audit.forget(CHAT_A);
  const key = `${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_ENGINE_AUDIT_LOG_STORAGE_KEY}`;
  assert.equal(raw.values.has(key), false);
});

test('the production factory scopes audit state and refuses a tab-local lock fallback', async () => {
  const raw = new FakeFileStorage();
  await assert.rejects(
    () => createPluginEngineAuditStore(raw, { graph: 'Demo', locks: {} }),
    /Web Locks are unavailable/,
  );
  const locks: WebLockManagerLike = {
    request: async <T>(_name: string, _options: { mode: 'exclusive' }, operation: () => Promise<T>): Promise<T> =>
      operation(),
  };
  const audit = await createPluginEngineAuditStore(raw, {
    graph: 'Demo',
    locks: { locks },
    digest: { sha256: async () => 'a'.repeat(64) },
  });
  await audit.record({ kind: 'tool', chatId: CHAT_A, tool: 'get_page' });
  const key = `${PLUGIN_ENGINE_STORAGE_SCOPE}/graphs/g1-${'a'.repeat(64)}/${PLUGIN_ENGINE_AUDIT_LOG_STORAGE_KEY}`;
  assert.equal(raw.values.has(key), true);
  assert.equal(key.includes('Demo'), false);
});

test('production audit scopes cannot enumerate a second graph or old unscoped receipts', async () => {
  const raw = new FakeFileStorage();
  raw.values.set(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_ENGINE_AUDIT_LOG_STORAGE_KEY}`, '{"legacy":true}\n');
  const locks: WebLockManagerLike = {
    request: async <T>(_name: string, _options: { mode: 'exclusive' }, operation: () => Promise<T>): Promise<T> =>
      operation(),
  };
  const digest = {
    sha256: async (value: string): Promise<string> => (value.endsWith('Demo') ? 'a'.repeat(64) : 'b'.repeat(64)),
  };
  const demo = await createPluginEngineAuditStore(raw, { graph: 'Demo', locks: { locks }, digest });
  const other = await createPluginEngineAuditStore(raw, { graph: 'Other graph', locks: { locks }, digest });

  await demo.record({ kind: 'tool', chatId: CHAT_A, tool: 'get_page' });
  assert.deepEqual(await other.list(), []);
  await other.record({ kind: 'tool', chatId: CHAT_B, tool: 'search_pages' });
  assert.deepEqual(
    (await demo.list()).map((record) => record.chatId),
    [CHAT_A],
  );
  const keys = [...raw.values.keys()].sort();
  assert.equal(
    keys.some((key) => key.includes('Demo') || key.includes('Other graph')),
    false,
  );
  assert.equal(
    keys.some((key) => key.startsWith(`${PLUGIN_ENGINE_STORAGE_SCOPE}/graphs/g1-${'a'.repeat(64)}/audit/`)),
    true,
  );
  assert.equal(
    keys.some((key) => key.startsWith(`${PLUGIN_ENGINE_STORAGE_SCOPE}/graphs/g1-${'b'.repeat(64)}/audit/`)),
    true,
  );
  assert.equal(raw.values.has(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${PLUGIN_ENGINE_AUDIT_LOG_STORAGE_KEY}`), true);
});
