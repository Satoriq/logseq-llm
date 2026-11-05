import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prefStore } from '../src/prefs.ts';
import type { StoredPrefs } from '../src/prefs.ts';

test('what you just chose counts at once, before the settings catch up', () => {
  const saved: StoredPrefs = {};
  const writes: StoredPrefs[] = [];
  const prefs = prefStore(() => saved, (p) => writes.push(p));
  prefs.set({ includePage: false });
  assert.equal(prefs.get().includePage, false, 'Logseq has not answered yet');
  assert.deepEqual(writes, [{ prefIncludePage: false }]);
  prefs.set({ includePage: true });
  assert.equal(prefs.get().includePage, true);
});

test('options come back as they went in', () => {
  const saved: StoredPrefs = {};
  const prefs = prefStore(() => saved, (p) => Object.assign(saved, p));
  prefs.set({ options: { fallback: 'haiku', web: true } });
  assert.deepEqual(prefs.get().options, { fallback: 'haiku', web: true });
});

test('the old web search setting still counts', () => {
  assert.deepEqual(prefStore(() => ({ prefWeb: true }), () => undefined).get().options, { web: true });
  assert.deepEqual(prefStore(() => ({ prefWeb: true, prefOptions: '{"web":false}' }), () => undefined).get().options, { web: false });
});

test('damaged options are dropped', () => {
  for (const prefOptions of ['{nope', '[1]', 'null']) assert.deepEqual(prefStore(() => ({ prefOptions }), () => undefined).get().options, {});
});

test('new chats start on Opus until you choose another default', () => {
  const saved: StoredPrefs = {};
  const prefs = prefStore(() => saved, (p) => Object.assign(saved, p));
  assert.deepEqual([prefs.get().provider, prefs.get().model], ['claude', 'opus']);
  prefs.set({ provider: 'ollama', model: 'gemma4:12b' });
  assert.deepEqual([prefs.get().provider, prefs.get().model], ['ollama', 'gemma4:12b']);
});

test('what an older panel remembered as your last pick is not a default', () => {
  const old = { prefProvider: 'ollama', prefModel: 'gemma4:12b' } as StoredPrefs;
  assert.equal(prefStore(() => old, () => undefined).get().model, 'opus');
});
