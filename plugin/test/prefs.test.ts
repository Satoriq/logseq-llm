import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prefStore } from '../src/settings/persisted-preferences/index.ts';
import type { StoredPrefs } from '../src/settings/persisted-preferences/index.ts';

test('what you just chose counts at once, before the settings catch up', () => {
  const saved: StoredPrefs = {};
  const writes: StoredPrefs[] = [];
  const prefs = prefStore(
    () => saved,
    (p) => writes.push(p),
  );
  prefs.set({ includePage: false });
  assert.equal(prefs.get().includePage, false, 'Logseq has not answered yet');
  assert.deepEqual(writes, [{ prefIncludePage: false }]);
  prefs.set({ includePage: true });
  assert.equal(prefs.get().includePage, true);
});

test('activity detail is global, persistent, and defaults to a calm summary', () => {
  const saved: StoredPrefs = {};
  const prefs = prefStore(
    () => saved,
    (p) => Object.assign(saved, p),
  );
  assert.equal(prefs.get().activityDetail, 'summary');
  prefs.set({ activityDetail: 'detailed' });
  assert.equal(saved.activityDetail, 'detailed');
  assert.equal(prefs.get().activityDetail, 'detailed');
  assert.equal(
    prefStore(
      () => ({ activityDetail: 'anything' as never }),
      () => undefined,
    ).get().activityDetail,
    'summary',
  );
});

test('appearance preferences persist safely and default to the existing theme', () => {
  const saved: StoredPrefs = {};
  const prefs = prefStore(
    () => saved,
    (p) => Object.assign(saved, p),
  );
  assert.deepEqual(prefs.get().appearance, {
    fontFamily: '',
    fontSize: 14,
    lightBackground: '',
    lightText: '',
    darkBackground: '',
    darkText: '',
  });
  prefs.set({
    appearance: {
      fontFamily: 'Inter',
      fontSize: 16,
      lightBackground: '#f8fafc',
      lightText: '#171717',
      darkBackground: '#111827',
      darkText: '#f8fafc',
    },
  });
  assert.equal(saved.appearanceFont, 'Inter');
  assert.equal(saved.appearanceSize, 16);
  assert.deepEqual(prefs.get().appearance, {
    fontFamily: 'Inter',
    fontSize: 16,
    lightBackground: '#f8fafc',
    lightText: '#171717',
    darkBackground: '#111827',
    darkText: '#f8fafc',
  });
});

test('options come back as they went in', () => {
  const saved: StoredPrefs = {};
  const prefs = prefStore(
    () => saved,
    (p) => Object.assign(saved, p),
  );
  prefs.set({ options: { fallback: 'haiku', web: true } });
  assert.deepEqual(prefs.get().options, { fallback: 'haiku', web: true });
});

test('the old web search setting still counts', () => {
  assert.deepEqual(
    prefStore(
      () => ({ prefWeb: true }),
      () => undefined,
    ).get().options,
    { web: true },
  );
  assert.deepEqual(
    prefStore(
      () => ({ prefWeb: true, prefOptions: '{"web":false}' }),
      () => undefined,
    ).get().options,
    { web: false },
  );
});

test('damaged options are dropped', () => {
  for (const prefOptions of ['{nope', '[1]', 'null']) {
    assert.deepEqual(
      prefStore(
        () => ({ prefOptions }),
        () => undefined,
      ).get().options,
      {},
    );
  }
});

test('new chats start on Opus until you choose another default', () => {
  const saved: StoredPrefs = {};
  const prefs = prefStore(
    () => saved,
    (p) => Object.assign(saved, p),
  );
  assert.deepEqual([prefs.get().provider, prefs.get().model], ['claude', 'opus']);
  prefs.set({ provider: 'ollama', model: 'gemma4:12b' });
  assert.deepEqual([prefs.get().provider, prefs.get().model], ['ollama', 'gemma4:12b']);
});

test('what an older panel remembered as your last pick is not a default', () => {
  const old = { prefProvider: 'ollama', prefModel: 'gemma4:12b' } as StoredPrefs;
  assert.equal(
    prefStore(
      () => old,
      () => undefined,
    ).get().model,
    'opus',
  );
});

test('clearing the legacy selected-chat preference removes its id', () => {
  const saved: StoredPrefs = { prefChatId: '11111111-1111-4111-8111-111111111111' };
  const prefs = prefStore(
    () => saved,
    (patch) => Object.assign(saved, patch),
  );
  assert.equal(prefs.get().chatId, '11111111-1111-4111-8111-111111111111');
  prefs.set({ chatId: null });
  assert.equal(saved.prefChatId, '');
  assert.equal(prefs.get().chatId, undefined);
});

test('context defaults to metadata-only for the main page and open right-sidebar pages', () => {
  const saved: StoredPrefs = {};
  const prefs = prefStore(
    () => saved,
    (patch) => Object.assign(saved, patch),
  );
  assert.deepEqual(prefs.get().context, {
    leftMetadata: true,
    leftText: false,
    rightMetadata: true,
    rightText: false,
    rightCollapsed: false,
  });
  prefs.set({
    context: { leftMetadata: false, leftText: true, rightMetadata: false, rightText: true, rightCollapsed: true },
  });
  assert.equal(
    saved.prefContext,
    '{"leftMetadata":false,"leftText":true,"rightMetadata":false,"rightText":true,"rightCollapsed":true}',
  );
  assert.deepEqual(prefs.get().context, {
    leftMetadata: false,
    leftText: true,
    rightMetadata: false,
    rightText: true,
    rightCollapsed: true,
  });
});
