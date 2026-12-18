import assert from 'node:assert/strict';
import { test } from 'node:test';
import { modelAction, handOffModel } from '../src/chat/chat-view/model-route.ts';

test('model selection moves empty tabs and hands off only idle chats across engines', () => {
  const state = { engine: undefined, route: 'plugin', hasChat: true, isBusy: false } as const;
  assert.equal(modelAction(state), 'handoff');
  assert.equal(modelAction({ ...state, isBusy: true }), 'busy');
  assert.equal(modelAction({ ...state, hasChat: false, isBusy: true }), 'move');
  assert.equal(modelAction({ ...state, engine: 'plugin' }), 'select');
  assert.equal(modelAction({ ...state, route: null }), 'select');
  assert.equal(modelAction({ ...state, route: 'bridge', engine: 'plugin' }), 'handoff');
});

test('failed handoff displays the reason', async () => {
  const messages: string[] = [];
  await handOffModel(
    {
      onHandOff: async () => {
        throw new Error('offline');
      },
    },
    { provider: 'test', model: 'test' },
    (message) => messages.push(message),
  );
  assert.match(messages[0]!, /offline/);
});
