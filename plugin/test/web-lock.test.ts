import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWebExclusiveLock, WebExclusiveLock } from '../src/engine/storage/index.ts';
import type { WebLockManagerLike } from '../src/engine/storage/index.ts';

class FakeWebLocks implements WebLockManagerLike {
  readonly names: string[] = [];
  #tails = new Map<string, Promise<void>>();

  async request<T>(name: string, options: { mode: 'exclusive' }, callback: () => Promise<T>): Promise<T> {
    assert.equal(options.mode, 'exclusive');
    this.names.push(name);
    const previous = this.#tails.get(name) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const completed = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.#tails.set(
      name,
      previous.then(() => completed),
    );
    await previous;
    try {
      return await callback();
    } finally {
      release();
    }
  }
}

function deferred(): { promise: Promise<void>; resolve(): void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('Web Locks serialize same-name engine storage operations across callers', async () => {
  const locks = new FakeWebLocks();
  const exclusive = new WebExclusiveLock(locks);
  const firstStarted = deferred();
  const releaseFirst = deferred();
  const order: string[] = [];

  const first = exclusive.runExclusive('chats/alpha', async () => {
    order.push('first-start');
    firstStarted.resolve();
    await releaseFirst.promise;
    order.push('first-end');
    return 1;
  });
  await firstStarted.promise;
  const second = exclusive.runExclusive('chats/alpha', async () => {
    order.push('second-start');
    return 2;
  });
  await Promise.resolve();
  assert.deepEqual(order, ['first-start']);
  releaseFirst.resolve();
  assert.deepEqual(await Promise.all([first, second]), [1, 2]);
  assert.deepEqual(order, ['first-start', 'first-end', 'second-start']);
  assert.deepEqual(locks.names, ['logseq-ai/engine-v1/chats/alpha', 'logseq-ai/engine-v1/chats/alpha']);
});

test('Web Locks reject unsafe names and have no unsafe local fallback', async () => {
  assert.throws(() => createWebExclusiveLock({}), /unavailable/);
  const exclusive = new WebExclusiveLock(new FakeWebLocks());
  await assert.rejects(() => exclusive.runExclusive('../other-window', async () => undefined), /safe relative/);
  await assert.rejects(() => exclusive.runExclusive('chats\\other-window', async () => undefined), /safe relative/);
});
