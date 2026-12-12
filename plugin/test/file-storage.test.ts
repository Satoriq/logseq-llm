import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PLUGIN_ENGINE_STORAGE_SCOPE, ScopedFileStorage } from '../src/engine/storage/index.ts';
import type { FileStorageLike } from '../src/engine/storage/index.ts';

class FakeFileStorage implements FileStorageLike {
  readonly values = new Map<string, unknown>();
  readonly getCalls: string[] = [];
  readonly hasCalls: string[] = [];

  getItem(key: string): Promise<unknown> {
    this.getCalls.push(key);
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
    this.hasCalls.push(key);
    return Promise.resolve(this.values.has(key));
  }

  allKeys(): Promise<string[]> {
    return Promise.resolve([...this.values.keys()]);
  }
}

test('scoped FileStorage keeps engine state in its own deterministic namespace', async () => {
  const raw = new FakeFileStorage();
  const storage = new ScopedFileStorage(raw);
  await storage.setItem('chats/alpha.jsonl', '{"version":1}\n');
  await storage.setItem('settings/state.json', '{"version":1}');
  raw.values.set('other-plugin/ignored.json', 'ignored');
  raw.values.set(PLUGIN_ENGINE_STORAGE_SCOPE + '-old/chats/ignored.jsonl', 'ignored');

  assert.equal(await storage.getItem('chats/alpha.jsonl'), '{"version":1}\n');
  assert.equal(await storage.hasItem('settings/state.json'), true);
  assert.deepEqual(await storage.allKeys(), ['chats/alpha.jsonl', 'settings/state.json']);
  await storage.removeItem('settings/state.json');
  assert.equal(await storage.getItem('settings/state.json'), undefined);
});

test('scoped FileStorage treats a missing host file as absent without issuing a read', async () => {
  const raw = new FakeFileStorage();
  const storage = new ScopedFileStorage(raw);

  assert.equal(await storage.getItem('privacy/policy.json'), undefined);
  assert.deepEqual(raw.hasCalls, [PLUGIN_ENGINE_STORAGE_SCOPE + '/privacy/policy.json']);
  assert.deepEqual(raw.getCalls, []);
});

test('scoped FileStorage refuses path traversal, ambiguous keys, and non-text values', async () => {
  const raw = new FakeFileStorage();
  const storage = new ScopedFileStorage(raw);
  await assert.rejects(() => storage.setItem('../outside', 'no'), /safe relative/);
  await assert.rejects(() => storage.setItem('chats//double', 'no'), /safe relative/);
  await assert.rejects(() => storage.setItem('chats\\windows', 'no'), /safe relative/);
  await assert.rejects(() => storage.setItem('chats/value', 42 as unknown as string), /must be text/);
  raw.values.set(PLUGIN_ENGINE_STORAGE_SCOPE + '/bad/../key', 'ignored');
  raw.values.set(PLUGIN_ENGINE_STORAGE_SCOPE + '/binary', { unexpected: true });
  assert.deepEqual(await storage.allKeys(), ['binary']);
  await assert.rejects(() => storage.getItem('binary'), /non-text/);
});
