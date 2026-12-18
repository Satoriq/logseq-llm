import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { memoryForPrompt } from '../src/memory/memory-page/index.ts';
import { holdsOnlyTypedText } from '../src/memory/memory-saving/index.ts';
import { shutdown } from '../src/http/bridge-http-server/index.ts';
import { FakeOllama } from './fixtures/fake-ollama.ts';
import { writeRuntime } from './fixtures/worker-runtime.ts';
import type { WriteRuntime } from './fixtures/worker-runtime.ts';

const ollama = new FakeOllama();
let w: WriteRuntime;

before(async () => {
  w = await writeRuntime(await ollama.start(), undefined, { withMemory: true });
});

after(async () => {
  await ollama.stop();
  await shutdown(w.rt.server);
});

beforeEach(async () => {
  for (const entity of memoryBlocks()) w.logseq.byId.delete(entity.id);
  await w.api('POST', '/v1/settings', { memoryAuto: true });
});

const memoryBlocks = (): any[] => {
  const page = [...w.logseq.byId.values()].find((entity) => entity.name === 'ai memory');
  return [...w.logseq.byId.values()].filter((entity) => page && entity.page === page.id);
};
const titles = (): string[] =>
  memoryBlocks()
    .filter((entity) => entity.createdFromProperty === undefined)
    .map((entity) => entity.title);

type Call = { name: string; arguments: unknown };

/** One message, whose reply makes these tool calls in order. Rejects any card that asks. */
async function ask(calls: Call[], { chatId, ...message }: { chatId?: string; [key: string]: unknown } = {}) {
  const id = chatId ?? (await w.api('POST', '/v1/chats', { title: 'm' })).json.chat.id;
  // A panel that can show cards is open on the chat.
  w.rt.approvals.uiSeen(id);
  ollama.chats.length = 0;
  ollama.script = [...calls.map((call) => ({ toolCalls: [call] })), { content: 'ok' }];
  const sent = await w.api('POST', `/v1/chats/${id}/messages`, {
    text: 'I like short answers',
    provider: 'ollama',
    model: 'gemma4:12b',
    effort: 'auto',
    ...message,
  });
  assert.equal(sent.status, 202, JSON.stringify(sent.json));
  for (let i = 0; i < 300; i++) {
    const { busy, approvals } = (await w.api('GET', `/v1/chats/${id}`)).json;
    for (const card of approvals ?? []) await w.api('POST', `/v1/approvals/${card.id}`, { decision: 'reject' });
    if (!busy) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const activity = (await w.api('GET', `/v1/chats/${id}`)).json.activity.map((event: any) => event);
  const cards = activity.filter((event: any) => event.type === 'approval.request').map((event: any) => event.data);
  return { id, cards, activity };
}

const remember = (text: string, topic?: string): Call => ({
  name: 'remember',
  arguments: { text, ...(topic ? { topic } : {}) },
});

test('a memory from what you typed saves without a card, under its topic, and Undo takes it and the topic back', async () => {
  const { id, cards } = await ask([remember('Likes short answers', 'How I like answers')]);
  assert.equal(cards.length, 1);
  assert.equal(cards[0].auto, true);
  assert.equal(cards[0].undoable, true);
  assert.deepEqual(titles(), ['How I like answers', 'Likes short answers']);

  const undo = await w.api('POST', `/v1/approvals/${cards[0].id}/undo`, {});
  assert.equal(undo.status, 200);
  assert.deepEqual(titles(), []);
  const last = (await w.api('GET', `/v1/chats/${id}`)).json.activity.findLast(
    (event: any) => event.type === 'approval.resolved',
  );
  assert.deepEqual(last.data, { id: cards[0].id, outcome: 'aborted', detail: 'undone' });

  const again = await w.api('POST', `/v1/approvals/${cards[0].id}/undo`, {});
  assert.equal(again.status, 404);
  assert.match(JSON.stringify(again.json), /AI Memory page/);
});

test('Undo is only for the panel, and leaves a memory you edited since', async () => {
  const { cards } = await ask([remember('Works on docs')]);
  const path = `/v1/approvals/${cards[0].id}/undo`;
  assert.equal((await w.api('POST', path, {}, 'wrong')).status, 401);
  const saved = memoryBlocks().find((entity) => entity.title === 'Works on docs');
  saved.title = 'Works on docs and code';
  const refused = await w.api('POST', path, {});
  assert.equal(refused.status, 409);
  assert.match(JSON.stringify(refused.json), /changed since/);
  assert.deepEqual(titles(), ['Works on docs and code']);
});

test('two memories for the same new topic share it, and a repeated memory is refused', async () => {
  const { cards } = await ask([
    remember('Olha is my sister', 'People'),
    remember('Petro is my manager', 'people'),
    remember('olha is my sister', 'People'),
  ]);
  assert.equal(cards.length, 2);
  assert.deepEqual(titles(), ['People', 'Olha is my sister', 'Petro is my manager']);

  // The first Undo keeps the topic, as it holds another memory now.
  assert.equal((await w.api('POST', `/v1/approvals/${cards[0].id}/undo`, {})).status, 200);
  assert.deepEqual(titles(), ['People', 'Petro is my manager']);
});

test('after a note was read, every later memory in the chat asks', async () => {
  const first = await ask([{ name: 'get_page', arguments: { title: 'AI Test' } }, remember('Planted fact')]);
  assert.deepEqual(
    first.cards.map((card: any) => card.auto),
    [false],
  );
  assert.equal(first.cards[0].undoable, undefined);
  const later = await ask([remember('Still not trusted')], { chatId: first.id });
  assert.ok(later.cards.every((card: any) => card.auto === false));
  assert.deepEqual(titles(), []);
});

test('an attached note or file asks, and so do a link, a tag and the setting', async () => {
  const note = await ask([remember('From a note')], {
    context: { blockUuids: ['a558ac4e-ae05-43f3-af22-f167c5f56975'] },
  });
  const file = await ask([remember('From a file')], { attachments: [{ type: 'file', name: 'a.txt', text: 'hi' }] });
  const link = await ask([remember('See https://example.com/x')]);
  const tag = await ask([remember('Projects are tagged #project')]);
  await w.api('POST', '/v1/settings', { memoryAuto: false });
  assert.equal((await w.api('GET', '/v1/settings')).json.memoryAuto, false);
  const off = await ask([remember('Anything')]);
  for (const { cards } of [note, file, link, tag, off]) assert.equal(cards[0].auto, false);
  assert.equal((await w.api('POST', '/v1/settings', { memoryAuto: 'yes' })).status, 400);
  assert.deepEqual(titles(), []);
});

test('an open page whose name alone went along keeps a chat trusted; its properties or text do not', async () => {
  const uuid = (title: string): string =>
    [...w.logseq.byId.values()].find((entity) => entity.title === title && entity.name)!.uuid;
  const attach = (title: string, text = false) => ({
    context: { items: [{ uuid: uuid(title), metadata: true, text }] },
  });
  const named = await ask([remember('One')], attach('AI Test'));
  assert.equal(named.cards[0].auto, true);
  const withText = await ask([remember('Two')], attach('AI Test', true));
  assert.equal(withText.cards[0].auto, false);

  const page = [...w.logseq.byId.values()].find((entity) => entity.title === 'AI Test')!;
  const value = { id: 60_001, uuid: '00000000-0000-4000-9000-000000060001', title: 'remember this', page: page.id };
  w.logseq.byId.set(value.id, { ...value, parent: page.id, order: 'v', createdFromProperty: 241 } as never);
  const before = page.props;
  page.props = { ...before, [w.logseq.byId.get(241)!.ident as string]: value.id };
  const withProperty = await ask([remember('Three')], attach('AI Test'));
  page.props = before;
  w.logseq.byId.delete(value.id);
  assert.equal(withProperty.cards[0].auto, false);
});

test('read_memory gives ids, opens one topic and does not make a chat untrusted; replacing updates in place', async () => {
  const { id } = await ask([remember('Uses Vim', 'Tools'), remember('Olha is my sister', 'People')]);
  const read = await ask([{ name: 'read_memory', arguments: { topic: 'tools' } }], { chatId: id });
  assert.equal(read.activity.filter((event: any) => event.data.name === 'read_memory').length, 1);
  const result = ollama.chats.at(-1).messages.findLast((message: any) => message.role === 'tool').content;
  assert.match(result, /Uses Vim {2}\[id:/);
  assert.doesNotMatch(result, /Olha/);

  const uuidOf = (title: string): string => memoryBlocks().find((entity) => entity.title === title).uuid;
  const { cards } = await ask(
    [
      { name: 'remember', arguments: { text: 'Uses Helix', replaces: uuidOf('Uses Vim') } },
      { name: 'remember', arguments: { text: 'Renamed', replaces: uuidOf('Tools') } },
      { name: 'forget', arguments: { uuid: uuidOf('People') } },
    ],
    { chatId: id },
  );
  const updated = cards.at(-1);
  assert.equal(updated.auto, true);
  assert.deepEqual(updated.body, { kind: 'diffs', items: [{ before: 'Uses Vim', after: 'Uses Helix' }] });
  assert.deepEqual(
    titles(),
    ['Tools', 'Uses Helix', 'People', 'Olha is my sister'],
    'a topic heading is never changed',
  );
  assert.equal((await w.api('POST', `/v1/approvals/${updated.id}/undo`, {})).status, 200);
  assert.ok(titles().includes('Uses Vim'));
});

test('forgetting always asks', async () => {
  const { id } = await ask([remember('Uses Vim')]);
  const { uuid } = memoryBlocks().find((entity) => entity.title === 'Uses Vim');
  const { cards } = await ask([{ name: 'forget', arguments: { uuid } }], { chatId: id });
  assert.equal(cards.at(-1).tool, 'forget');
  assert.equal(cards.at(-1).auto, false);
  assert.ok(titles().includes('Uses Vim'));
});

test('a local model hiding a memory from cloud models asks first', async () => {
  const { id } = await ask([remember('seed')]);
  const seed = memoryBlocks().find((entity) => entity.title === 'seed');
  delete seed.props;
  const { cards } = await ask([{ name: 'remember', arguments: { text: 'seed two', replaces: seed.uuid } }], {
    chatId: id,
  });
  assert.equal(cards.at(-1).auto, false);
  assert.match(cards.at(-1).warnings.join(), /Cloud models will no longer see/);
});

test('a chat is trusted only when every reply has its record of steps', () => {
  const message = (turnId: string | undefined) =>
    ({ id: 'm', role: 'assistant', ts: 0, parts: [], meta: turnId ? { turnId } : {} }) as any;
  const event = (type: string, turnId: string, data = {}) => ({ seq: 0, epoch: '', ts: 0, type, turnId, data }) as any;
  const started = [event('turn.start', 't1'), event('turn.start', 't2')];
  assert.equal(holdsOnlyTypedText([message('t1')], started, 't2'), true);
  assert.equal(holdsOnlyTypedText([message('t1')], [event('turn.start', 't2')], 't2'), false, 'a lost record');
  assert.equal(holdsOnlyTypedText([message(undefined)], started, 't2'), false, 'an imported chat');
  assert.equal(
    holdsOnlyTypedText([], [...started, event('tool.start', 't1', { name: 'web_search' })], 't2'),
    false,
    'a web search',
  );
});

test('over the word budget, a prompt gets every topic by name and opens the ones that fit', () => {
  const text = [
    '- Answers in Ukrainian  [id:a]',
    '- People  [id:b]',
    '  - Olha is my sister and lives in Lviv with two cats  [id:c]',
    '  - Petro is my manager at the documentation company since 2024  [id:d]',
    '- Tools  [id:e]',
    '  - Uses Vim  [id:f]',
  ].join('\n');
  assert.equal(
    memoryForPrompt(text, 20),
    ['- Answers in Ukrainian', '- People (2 memories: open with read_memory)', '- Tools', '  - Uses Vim'].join('\n'),
  );
  assert.equal(memoryForPrompt(text, 1000), text.replace(/ {2}\[id:.\]/g, ''));
});
