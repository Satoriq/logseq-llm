import { sendInput } from '../src/chat/chat-view/outgoing-message.ts';
import { prefStore } from '../src/settings/persisted-preferences/index.ts';
import type { StoredPrefs } from '../src/settings/persisted-preferences/index.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { effectiveAuto, toggleChatAuto } from '../src/settings/approval-preferences.ts';
import type { AutoApprove } from '../src/contracts/plugin-contracts.ts';

const defaults: AutoApprove = { writes: true, edits: false, deletes: true };

test('chat approval rules initially mirror plugin defaults without taking ownership', () => {
  assert.deepEqual(effectiveAuto(undefined, defaults), defaults);
  assert.notEqual(
    effectiveAuto(undefined, defaults),
    defaults,
    'the modal draft never aliases the global settings object',
  );
});

test('changing a visible rule creates only a chat override and restoring defaults re-inherits', () => {
  const changed = toggleChatAuto(undefined, defaults, 'edits');
  assert.deepEqual(changed, { writes: true, edits: true, deletes: true });
  assert.deepEqual(defaults, { writes: true, edits: false, deletes: true }, 'the plugin default stays unchanged');
  assert.equal(toggleChatAuto(changed, defaults, 'edits'), undefined);
});

test('each visible switch starts from the effective chat rule', () => {
  const own: AutoApprove = { writes: false, edits: true, deletes: false };
  assert.deepEqual(effectiveAuto(own, defaults), own);
  assert.deepEqual(toggleChatAuto(own, defaults, 'writes'), { writes: true, edits: true, deletes: false });
});

test('existing chats follow live approval settings until overridden, without saving defaults on tabs', () => {
  const stored: StoredPrefs = {};
  const prefs = prefStore(
    () => stored,
    () => {},
  );
  const chatOptions: { auto?: AutoApprove } = {};
  const controls = {
    providerId: 'codex',
    chatOptions,
    get globalAuto() {
      return prefs.get().chatApprovalDefaults;
    },
  } as Parameters<typeof sendInput>[1];
  const send = () => sendInput({ text: 'Hi', attachments: [] }, controls, []).options?.auto;
  const review = { writes: false, edits: false, deletes: false };
  assert.deepEqual(send(), review);
  stored.chatAutoWrites = true;
  stored.chatAutoDeletes = true;
  assert.deepEqual(send(), defaults);
  assert.deepEqual(chatOptions, {});
  chatOptions.auto = review;
  stored.chatAutoEdits = true;
  assert.deepEqual(send(), review);
  delete chatOptions.auto;
  assert.deepEqual(send(), { writes: true, edits: true, deletes: true });
});
