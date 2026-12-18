import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GraphReader } from '../src/graph/graph-reader/index.ts';
import { HttpError } from '../src/http/http-error.ts';
import { parseFoundNotes } from '../src/http/chat-request-parsers.ts';
import { Policy } from '../src/policy/privacy-policy/index.ts';
import { NoteSources } from '../src/rag/note-sources.ts';
import { PanelNoteSearch, searchKnowledgeTool } from '../src/rag/panel-note-search.ts';
import type { ToolContext } from '../src/tools/tool-contracts/index.ts';
import { FakeLogseq } from './fixtures/fake-graph.ts';

// Blocks on the sample page "AI Test".
const APPLES = 'a558ac4e-ae05-43f3-af22-f167c5f56975';
const SECRET = 'ef13d15c-eb66-4eb1-ab54-edbae48baa8e';
const LOCAL_ONLY = '44402c58-25a1-4806-9f1f-f4771a8e2d63';
const MISSING = '00000000-0000-4000-8000-00000000ffff';

function sources(): NoteSources {
  const graph = new FakeLogseq();
  return new NoteSources({
    reader: new GraphReader({ run: graph.run, graph: 'AI Sandbox' }),
    policy: new Policy({ deny: [], allow: [] }),
    ensureGraph: async () => undefined,
  });
}

test("found notes are read again in the reading model's privacy view", async () => {
  const refs = [APPLES, SECRET, LOCAL_ONLY, MISSING].map((uuid) => ({ uuid, ordinal: 0 }));
  const cloud = await sources().render(refs, 'cloud');
  assert.match(cloud.text, /Apples are red/);
  assert.match(cloud.text, /A child block about apples/, 'its direct child comes along');
  assert.doesNotMatch(
    cloud.text,
    /This one is secret|Local only note/,
    'a cloud model never gets #private or local-only notes, whatever the panel sent',
  );
  assert.deepEqual(
    cloud.sources.map((source) => source.uuid),
    [APPLES],
  );

  const local = await sources().render(refs, 'local');
  assert.match(local.text, /This one is secret/);
  assert.match(local.text, /Local only note/);
  assert.equal(local.sources.length, 3, 'a deleted block is skipped');
  assert.match(local.text, /^\[1\]/m);
  assert.match(local.text, /^\[3\]/m, 'sources are numbered in order');
});

function context(patch: Partial<ToolContext> = {}): {
  ctx: ToolContext;
  events: { type: string; data: Record<string, unknown> }[];
} {
  const events: { type: string; data: Record<string, unknown> }[] = [];
  return {
    events,
    ctx: {
      locality: 'cloud',
      chatId: 'chat-1',
      turnId: 'turn-1',
      emit: (type, data) => void events.push({ type, data }),
      ...patch,
    },
  };
}

test('search_knowledge asks the panel showing the chat, then reads what it found', async () => {
  const search = new PanelNoteSearch({ panelWatching: (chatId) => chatId === 'chat-1', graph: () => 'AI Sandbox' });
  const tool = searchKnowledgeTool(search, sources());
  assert.equal(tool.chatOnly, true, '@ai turns have no panel to ask');
  assert.equal(tool.apps, undefined, 'without the Connected apps channel, apps are not offered it');
  const { ctx, events } = context();
  const running = tool.run({ query: 'apples' }, ctx);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.length, 1);
  assert.equal(events[0]?.type, 'notes.search');
  assert.deepEqual(
    { ...events[0]?.data, id: 'x' },
    { id: 'x', query: 'apples', locality: 'cloud', graph: 'AI Sandbox' },
  );
  assert.ok(
    search.complete(String(events[0]?.data.id), {
      refs: [
        { uuid: SECRET, ordinal: 0 },
        { uuid: APPLES, ordinal: 0 },
      ],
    }),
  );
  const output = await running;
  assert.match(output.text, /Apples are red/);
  assert.doesNotMatch(output.text, /This one is secret/, 'the panel cannot widen what a cloud model reads');
  assert.ok(output.sentUuids.includes(APPLES));
  assert.equal(search.complete(String(events[0]?.data.id), { refs: [] }), false, 'an answer counts once');
});

test("search_knowledge fails fast without a panel, and reports the panel's own errors and silence", async () => {
  const quiet = new PanelNoteSearch({ panelWatching: () => false, graph: () => 'AI Sandbox' });
  const none = context();
  await assert.rejects(
    searchKnowledgeTool(quiet, sources()).run({ query: 'apples' }, none.ctx),
    /no panel is showing this chat/,
  );
  assert.equal(none.events.length, 0, 'nothing is asked when nobody can answer');

  const search = new PanelNoteSearch({ panelWatching: () => true, graph: () => 'AI Sandbox', timeoutMs: 30 });
  const failing = context();
  const refused = searchKnowledgeTool(search, sources()).run({ query: 'apples' }, failing.ctx);
  await new Promise((resolve) => setImmediate(resolve));
  search.complete(String(failing.events[0]?.data.id), { error: 'Build the note index in Settings first.' });
  await assert.rejects(refused, /Build the note index/);

  await assert.rejects(
    searchKnowledgeTool(search, sources()).run({ query: 'apples' }, context().ctx),
    /did not answer in time/,
  );
  await assert.rejects(
    searchKnowledgeTool(search, sources()).run({ query: 'apples' }, context({ client: 'claude-desktop' }).ctx),
    /only in Logseq AI panel chats and connected apps/,
  );
});

test('a connected app searches through the Connected apps channel, read in the cloud view', async () => {
  const APPS = '00000000-0000-4000-8000-0000000000a1';
  const appEvents: { type: string; data: Record<string, unknown> }[] = [];
  const channel = {
    chatId: APPS,
    emit: (type: string, data: Record<string, unknown>) => void appEvents.push({ type, data }),
    app: true,
  };
  const search = new PanelNoteSearch({ panelWatching: (chatId) => chatId === APPS, graph: () => 'AI Sandbox' });
  const tool = searchKnowledgeTool(search, sources(), channel);
  assert.equal(tool.apps, true);
  // An app's call has no emit of its own: the tool uses the channel, never the chat's stream.
  const { ctx, events } = context({ client: 'claude-desktop', chatId: APPS, emit: undefined });
  const running = tool.run({ query: 'apples' }, ctx);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.length, 0);
  assert.equal(appEvents[0]?.type, 'notes.search');
  assert.equal(appEvents[0]?.data.locality, 'cloud');
  search.complete(String(appEvents[0]?.data.id), {
    refs: [
      { uuid: SECRET, ordinal: 0 },
      { uuid: APPLES, ordinal: 0 },
    ],
  });
  const output = await running;
  assert.match(output.text, /Apples are red/);
  assert.doesNotMatch(output.text, /This one is secret/, 'the app gets the cloud view');

  const closed = new PanelNoteSearch({ panelWatching: () => false, graph: () => 'AI Sandbox' });
  await assert.rejects(
    searchKnowledgeTool(closed, sources(), channel).run({ query: 'apples' }, ctx),
    /needs Logseq open with the Logseq AI plugin/,
  );
});

test('what the panel found for @ai notes is ids only, for the notes in that event', () => {
  const note = '00000000-0000-4000-8000-0000000000a1';
  const other = '00000000-0000-4000-8000-0000000000b2';
  const found = parseFoundNotes(
    { [note.toUpperCase()]: [{ uuid: APPLES, ordinal: 1 }], [other]: [{ uuid: APPLES, ordinal: 0 }] },
    [note],
  );
  assert.deepEqual(
    [...found.entries()],
    [[note, [{ uuid: APPLES, ordinal: 1 }]]],
    'a note not in this event is ignored',
  );
  assert.equal(parseFoundNotes(undefined, [note]).size, 0);
  for (const bad of [
    'text',
    [note],
    { 'not-a-uuid': [] },
    { [note]: [{ uuid: APPLES, text: 'note text is never accepted' }] },
  ]) {
    assert.throws(() => parseFoundNotes(bad, [note]), HttpError);
  }
});
