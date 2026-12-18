import assert from 'node:assert/strict';
import { test } from 'node:test';
import { APPS_CHAT_ID, BridgeChannels, INBOX_CHAT_ID } from '../src/app/bridge-channels.ts';
import { answerPanelRequest } from '../src/chat/panel-requests/index.ts';
import type { BridgeEvent } from '../src/contracts/plugin-contracts.ts';

const ID = '00000000-0000-4000-8000-0000000000c1';
const PAGE = '00000000-0000-4000-8000-000000000197';
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
const event = (type: string, data: Record<string, unknown>, ago = 0, seq = 1): BridgeEvent => ({
  seq,
  epoch: 'e',
  type,
  ts: Date.now() - ago,
  data,
});

function fakeBridge() {
  const streams = new Map<string, (event: BridgeEvent) => void>();
  const searches: unknown[] = [];
  const actions: unknown[] = [];
  let stopped = 0;
  return {
    streams,
    searches,
    actions,
    stopped: () => stopped,
    subscribe(chatId: string, _after: number, { onEvent }: { onEvent: (event: BridgeEvent) => void }) {
      streams.set(chatId, onEvent);
      return () => void stopped++;
    },
    async completeNoteSearch(id: string, result: unknown) {
      searches.push({ id, result });
      return { ok: true };
    },
    async completeEditorAction(id: string, ok: boolean, message?: string) {
      actions.push({ id, ok, ...(message ? { message } : {}) });
      return { ok: true };
    },
  };
}

test('Connected apps and the Inbox are followed: cards reach the panel, fresh ones open it', async () => {
  const bridge = fakeBridge();
  const shown: string[] = [];
  let inbox = 0;
  let opened = 0;
  const channels = new BridgeChannels({
    bridge: () => bridge as never,
    panel: () => ({ appEvent: (e) => void shown.push(e.type), inboxChanged: async () => void inbox++ }),
    open: () => void opened++,
    requests: {},
  });
  channels.start();
  assert.deepEqual(
    [...bridge.streams.keys()].sort(),
    [APPS_CHAT_ID, INBOX_CHAT_ID].sort(),
    'following them is what tells the Bridge a card can be seen',
  );
  bridge.streams.get(APPS_CHAT_ID)?.(event('approval.request', { id: 'x', auto: false }, 60_000));
  assert.equal(opened, 0, 'a replayed old card does not pop the panel open');
  bridge.streams.get(APPS_CHAT_ID)?.(event('approval.request', { id: 'y', auto: false }));
  bridge.streams.get(APPS_CHAT_ID)?.(event('turn.text', { text: 'ignored' }));
  assert.deepEqual(shown, ['approval.request', 'approval.request']);
  assert.equal(opened, 1);
  bridge.streams.get(INBOX_CHAT_ID)?.(event('inbox.changed', { state: 'draft' }));
  await settle();
  assert.equal(inbox, 1);
  assert.equal(opened, 2, 'a new @ai draft opens the panel');
  const later: string[] = [];
  channels.replayTo({ appEvent: (e) => void later.push(String(e.data.id)), inboxChanged: async () => undefined });
  assert.deepEqual(later, ['x', 'y'], 'a panel opened later still gets the cards');
  channels.start();
  assert.equal(bridge.stopped(), 2, 'a new connection closes the old streams');
});

test("a connected app searches this window's index and renames through it; another graph stays silent", async () => {
  const bridge = fakeBridge();
  const renamed: string[] = [];
  let graph = 'AI Sandbox';
  const channels = new BridgeChannels({
    bridge: () => bridge as never,
    panel: () => null,
    open: () => undefined,
    requests: {
      showsGraph: async (name) => name === graph,
      searchNotes: async ({ query, locality }) =>
        query === 'apples' && locality === 'cloud' ? [{ uuid: PAGE, ordinal: 0 }] : [],
      renamePage: async (oldTitle, newTitle) => void renamed.push(`${oldTitle}→${newTitle}`),
    },
  });
  channels.start();
  const apps = bridge.streams.get(APPS_CHAT_ID)!;
  apps(event('notes.search', { id: ID, query: 'apples', locality: 'cloud', graph: 'AI Sandbox' }));
  apps(event('editor.rename_page', { id: ID, oldTitle: 'Old', newTitle: 'New', pageUuid: PAGE, graph: 'AI Sandbox' }));
  await settle();
  assert.deepEqual(bridge.searches, [{ id: ID, result: { refs: [{ uuid: PAGE, ordinal: 0 }] } }]);
  assert.deepEqual(renamed, ['Old→New']);
  assert.deepEqual(bridge.actions, [{ id: ID, ok: true }]);

  graph = 'Demo';
  apps(event('notes.search', { id: ID, query: 'apples', locality: 'cloud', graph: 'AI Sandbox' }));
  apps(event('editor.rename_page', { id: ID, oldTitle: 'Old', newTitle: 'New', pageUuid: PAGE, graph: 'AI Sandbox' }));
  apps(event('notes.search', { id: ID, query: 'apples', locality: 'cloud', graph: 'AI Sandbox' }, 60_000));
  await settle();
  assert.equal(bridge.searches.length, 1, 'a window showing another graph leaves the answer to the one that shows it');
  assert.equal(renamed.length, 1);
});

test('a request is answered with the reason when this window cannot do it', async () => {
  const bridge = fakeBridge();
  const deps = {
    bridge,
    showsGraph: async () => true,
    searchNotes: async () => {
      throw new Error('This graph has no note index yet.');
    },
    renamePage: async () => {
      throw new Error('The page changed while its rename card was open.');
    },
  };
  assert.equal(
    answerPanelRequest(event('notes.search', { id: ID, query: 'x', locality: 'local', graph: 'G' }), deps),
    true,
  );
  assert.equal(
    answerPanelRequest(event('editor.rename_page', { id: ID, oldTitle: 'A', newTitle: 'B', pageUuid: PAGE }), deps),
    true,
    'an older Bridge sends no graph',
  );
  assert.equal(answerPanelRequest(event('notes.search', { id: 'not-a-uuid', query: 'x', graph: 'G' }), deps), true);
  assert.equal(answerPanelRequest(event('turn.text', {}), deps), false);
  await settle();
  assert.deepEqual(bridge.searches, [{ id: ID, result: { error: 'This graph has no note index yet.' } }]);
  assert.deepEqual(bridge.actions, [
    { id: ID, ok: false, message: 'The page changed while its rename card was open.' },
  ]);
});
