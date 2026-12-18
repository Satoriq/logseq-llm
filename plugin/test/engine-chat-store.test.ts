import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createPluginEngineChatStore,
  EngineChatStore,
  ENGINE_CHAT_LOCK_NAME,
  ENGINE_CHAT_STORAGE_PREFIX,
  pluginEngineChatGraphStorageScope,
} from '../src/engine/chat-store/index.ts';
import {
  PLUGIN_ENGINE_STORAGE_SCOPE,
  pluginEngineGraphStorageScope,
  ScopedFileStorage,
} from '../src/engine/storage/index.ts';
import type { FileStorageLike } from '../src/engine/storage/index.ts';
import type { WebLockManagerLike } from '../src/engine/storage/index.ts';
import type { ExclusiveLock } from '../../core/src/contracts/storage-port.ts';

const CHAT_A = '00000000-0000-4000-8000-0000000000a1';
const MESSAGE_A = '00000000-0000-4000-8000-0000000000b1';
const MESSAGE_B = '00000000-0000-4000-8000-0000000000b2';
const CHAT_B = '00000000-0000-4000-8000-0000000000a2';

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
  #tail = Promise.resolve();

  async runExclusive<T>(name: string, operation: () => Promise<T>): Promise<T> {
    this.names.push(name);
    const previous = this.#tail;
    let release: () => void = () => undefined;
    this.#tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }
}

function ids(...values: string[]): () => string {
  let index = 0;
  return () => {
    const value = values[index];
    index += 1;
    if (!value) throw new Error('test ran out of UUIDs');
    return value;
  };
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
  createId = ids(CHAT_A, MESSAGE_A, MESSAGE_B),
  now = clock(100, 110, 120),
): { chats: EngineChatStore; lock: SerialLock } {
  return { chats: new EngineChatStore({ storage: new ScopedFileStorage(raw), lock, createId, now }), lock };
}

test('the shared graph scope preserves the existing chat namespace digest', async () => {
  let supplied = '';
  const digest = {
    sha256: async (value: string): Promise<string> => {
      supplied = value;
      return 'a'.repeat(64);
    },
  };
  const chatScope = await pluginEngineChatGraphStorageScope('Demo', digest);
  assert.equal(supplied, 'logseq-ai/plugin-engine/chat-scope/v1\0Demo');
  assert.equal(chatScope, `${PLUGIN_ENGINE_STORAGE_SCOPE}/graphs/g1-${'a'.repeat(64)}`);
  assert.equal(await pluginEngineGraphStorageScope('Demo', digest), chatScope);
});

test('engine chats are isolated versioned JSONL journals and never import legacy state', async () => {
  const raw = new FakeFileStorage();
  raw.values.set(`legacy/chats/${CHAT_B}.jsonl`, '{"old":true}\n');
  raw.values.set(`other-plugin/chats/${CHAT_B}.jsonl`, '{"old":true}\n');
  const { chats } = store(raw);

  assert.deepEqual(await chats.list(), []);
  const meta = await chats.create('  Engine beta  ');
  assert.deepEqual(meta, {
    version: 1,
    id: CHAT_A,
    title: 'Engine beta',
    createdAt: 100,
    updatedAt: 100,
    messageCount: 0,
  });
  assert.deepEqual(await chats.list(), [meta]);
  assert.deepEqual([...raw.values.keys()].sort(), [
    `${PLUGIN_ENGINE_STORAGE_SCOPE}/${ENGINE_CHAT_STORAGE_PREFIX}${CHAT_A}.jsonl`,
    `legacy/chats/${CHAT_B}.jsonl`,
    `other-plugin/chats/${CHAT_B}.jsonl`,
  ]);

  const journal = String(raw.values.get(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${ENGINE_CHAT_STORAGE_PREFIX}${CHAT_A}.jsonl`));
  assert.equal(
    journal,
    `${JSON.stringify({
      kind: 'meta',
      version: 1,
      id: CHAT_A,
      title: 'Engine beta',
      createdAt: 100,
      updatedAt: 100,
    })}\n`,
  );
  assert.deepEqual(await chats.read(CHAT_A), { meta, messages: [] });
});

test('engine chat appends serialize under one collection lock and preserve contiguous history', async () => {
  const raw = new FakeFileStorage();
  const lock = new SerialLock();
  const { chats } = store(raw, lock);
  await chats.create();

  const [first, second] = await Promise.all([
    chats.append(CHAT_A, 'user', 'first'),
    chats.append(CHAT_A, 'assistant', 'second'),
  ]);
  assert.deepEqual([first.sequence, second.sequence], [1, 2]);
  const chat = await chats.read(CHAT_A);
  assert.deepEqual(
    chat?.messages.map((message) => [message.sequence, message.role, message.text]),
    [
      [1, 'user', 'first'],
      [2, 'assistant', 'second'],
    ],
  );
  assert.equal(chat?.meta.updatedAt, 120);
  assert.deepEqual(lock.names, [
    ENGINE_CHAT_LOCK_NAME,
    ENGINE_CHAT_LOCK_NAME,
    ENGINE_CHAT_LOCK_NAME,
    ENGINE_CHAT_LOCK_NAME,
  ]);
});

test('engine chat journals fail closed on malformed records, unsafe ids, and stray chat keys', async () => {
  const raw = new FakeFileStorage();
  const { chats } = store(raw);
  raw.values.set(
    `${PLUGIN_ENGINE_STORAGE_SCOPE}/${ENGINE_CHAT_STORAGE_PREFIX}${CHAT_A}.jsonl`,
    `${JSON.stringify({ kind: 'meta', version: 1, id: CHAT_A, title: 'Broken', createdAt: 1, updatedAt: 1 })}\n` +
      `{not json}\n`,
  );
  await assert.rejects(() => chats.read(CHAT_A), /invalid engine chat journal: record 2 is not valid JSON/);
  await assert.rejects(() => chats.read('../bridge-chat'), /invalid engine chat id/);

  raw.values.delete(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${ENGINE_CHAT_STORAGE_PREFIX}${CHAT_A}.jsonl`);
  raw.values.set(`${PLUGIN_ENGINE_STORAGE_SCOPE}/chats/not-a-uuid.jsonl`, '{}');
  await assert.rejects(() => chats.list(), /chat storage key has an unsupported shape/);
});

test('engine chat remove changes only its own journal', async () => {
  const raw = new FakeFileStorage();
  const { chats } = store(raw, new SerialLock(), ids(CHAT_A), clock(100));
  await chats.create();
  raw.values.set('unrelated-setting', 'keep');
  await chats.remove(CHAT_A);
  assert.equal(raw.values.has(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${ENGINE_CHAT_STORAGE_PREFIX}${CHAT_A}.jsonl`), false);
  assert.equal(raw.values.get('unrelated-setting'), 'keep');
  assert.deepEqual(await chats.list(), []);
});

test('the production factory scopes state and refuses to run without browser Web Locks', async () => {
  const raw = new FakeFileStorage();
  await assert.rejects(
    () => createPluginEngineChatStore(raw, { graph: 'Demo', locks: {} }),
    /Web Locks are unavailable/,
  );
  const locks: WebLockManagerLike = {
    request: async <T>(_name: string, _options: { mode: 'exclusive' }, operation: () => Promise<T>): Promise<T> =>
      operation(),
  };
  const chats = await createPluginEngineChatStore(raw, {
    graph: 'Demo',
    locks: { locks },
    digest: { sha256: async () => 'a'.repeat(64) },
  });
  await chats.create();
  const key = [...raw.values.keys()][0] ?? '';
  assert.equal(
    key.startsWith(`${PLUGIN_ENGINE_STORAGE_SCOPE}/graphs/g1-${'a'.repeat(64)}/${ENGINE_CHAT_STORAGE_PREFIX}`),
    true,
  );
  assert.equal(key.includes('Demo'), false);
});

test("production graph scopes keep one graph from enumerating another graph's journals", async () => {
  const raw = new FakeFileStorage();
  raw.values.set(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${ENGINE_CHAT_STORAGE_PREFIX}${CHAT_A}.jsonl`, '{"legacy":true}\n');
  const locks: WebLockManagerLike = {
    request: async <T>(_name: string, _options: { mode: 'exclusive' }, operation: () => Promise<T>): Promise<T> =>
      operation(),
  };
  const digest = {
    sha256: async (value: string): Promise<string> => (value.endsWith('Demo') ? 'a'.repeat(64) : 'b'.repeat(64)),
  };
  const demo = await createPluginEngineChatStore(raw, { graph: 'Demo', locks: { locks }, digest });
  const other = await createPluginEngineChatStore(raw, { graph: 'Other graph', locks: { locks }, digest });

  const demoChat = await demo.create('Demo only');
  assert.deepEqual(await other.list(), []);
  assert.deepEqual(
    (await demo.list()).map((chat) => chat.id),
    [demoChat.id],
  );
  await other.create('Other only');

  const keys = [...raw.values.keys()].sort();
  assert.equal(
    keys.some((key) => key.includes('Demo') || key.includes('Other graph')),
    false,
  );
  assert.equal(
    keys.some((key) => key.startsWith(`${PLUGIN_ENGINE_STORAGE_SCOPE}/graphs/g1-${'a'.repeat(64)}/`)),
    true,
  );
  assert.equal(
    keys.some((key) => key.startsWith(`${PLUGIN_ENGINE_STORAGE_SCOPE}/graphs/g1-${'b'.repeat(64)}/`)),
    true,
  );
  assert.equal(raw.values.has(`${PLUGIN_ENGINE_STORAGE_SCOPE}/${ENGINE_CHAT_STORAGE_PREFIX}${CHAT_A}.jsonl`), true);
  await assert.rejects(
    () => createPluginEngineChatStore(raw, { graph: 'not\na graph', locks: { locks }, digest }),
    /active Logseq graph name/,
  );
});
