import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { shutdown } from '../src/http/bridge-http-server/index.ts';
import { INBOX_CHAT_ID, mentionsAi, workerPrompt } from '../src/automation/graph-request-worker/index.ts';
import { FakeOllama } from './fixtures/fake-ollama.ts';
import { writeRuntime } from './fixtures/worker-runtime.ts';
import type { WriteRuntime } from './fixtures/worker-runtime.ts';

const ollama = new FakeOllama();
const LOCAL = { provider: 'ollama', model: 'gemma4:12b' };
let w: WriteRuntime;

const uuid = (n: number): string => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
let nextId = 50_000;

/** A new block on the page "AI Test" (id 194). */
function block(title: string, patch: Record<string, unknown> = {}): string {
  const id = nextId++;
  const u = uuid(id);
  w.logseq.byId.set(id, { id, uuid: u, title, page: 194, parent: 194, order: `y${id}`, ...patch } as never);
  return u;
}

const report = (...uuids: string[]) => w.api('POST', '/v1/graph-events', { uuids });
const inbox = async (): Promise<any[]> => (await w.api('GET', '/v1/inbox')).json.jobs;
const writes = (): any[] =>
  w.logseq.calls.filter((call) => call.command[0] === 'upsert' && call.command[1] === 'block');
const pause = (ms = 10): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForReply(blockUuid: string): Promise<any> {
  for (let i = 0; i < 300; i++) {
    const reply = writes().findLast((call) => call.options['target-uuid'] === blockUuid);
    if (reply) return reply;
    await pause();
  }
  assert.fail(`no answer was posted below ${blockUuid}`);
}

/** Lets asynchronous graph-event handling settle when it should do nothing. */
const settled = (): Promise<void> => pause(80);

before(async () => {
  w = await writeRuntime(await ollama.start());
});

after(async () => {
  w.rt.turns.cancelAll();
  await ollama.stop();
  await shutdown(w.rt.server);
});

beforeEach(async () => {
  ollama.chats.length = 0;
  ollama.script = [{ content: 'Here is the answer.' }];
  ollama.failWith = null;
  w.logseq.calls.length = 0;
  await w.api('POST', '/v1/settings', { worker: LOCAL });
  await w.api('POST', '/v1/settings', { workerWeb: false });
  // Only migration-era requests can be in the Inbox. Clear any such fixture leftovers.
  for (const job of await inbox()) {
    if (job.state !== 'working') await w.api('POST', `/v1/inbox/${job.id}`, { decision: 'reject' });
  }
});

test('@ai counts as a word, not as part of an address', () => {
  for (const yes of ['@ai do this', 'please @ai.', 'hey (@ai)', 'line one\n@ai two', '@AI shout', 'ok @ai, thanks']) {
    assert.ok(mentionsAi(yes), yes);
  }
  for (const no of ['me@ai.dev', '@aim high', '@ai-bot', '@ai.dev', 'email@ai', 'nothing here']) {
    assert.ok(!mentionsAi(no), no);
  }
});

test('@ai posts the answer below its source immediately, without an Inbox item', async () => {
  const source = block('@ai what is in my notes?');
  await report(source);
  const reply = await waitForReply(source);

  assert.equal(reply.options.pos, 'last-child');
  assert.equal(reply.options.content, 'Here is the answer.');
  assert.equal(reply.options['update-tags'], '["ai"]');
  assert.deepEqual(await inbox(), []);
});

test('@ai gets the notes the panel found for it, read again by the Bridge', async () => {
  // On the page "AI Test 2", so the page around it does not already hold the found note.
  const source = block('@ai what colour are apples?', { page: 197, parent: 197 });
  await w.api('POST', '/v1/graph-events', {
    uuids: [source],
    found: { [source]: [{ uuid: 'a558ac4e-ae05-43f3-af22-f167c5f56975', ordinal: 0 }] },
  });
  await waitForReply(source);
  assert.match(JSON.stringify(ollama.chats.at(-1)), /Apples are red/);
});

test('a comment gets its answer in the same comment thread', async () => {
  const target = block('Some note');
  const targetId = [...w.logseq.byId.values()].find((entity) => entity.uuid === target)?.id;
  const area = nextId;
  block('Comments', { parent: targetId, tags: [251] });
  const source = block('@ai explain this', { parent: area, tags: [250] });
  await report(source);

  const reply = await waitForReply(source);
  assert.equal(reply.options.pos, 'sibling');
  assert.equal(reply.options['update-tags'], '["Comment" "ai"]');
});

test('the answer is saved word for word as one block', async () => {
  const text = 'ai-access:: none\nkey:: value\n- a list';
  ollama.script = [{ content: text }];
  const source = block('@ai show me');
  await report(source);

  const reply = await waitForReply(source);
  assert.equal(reply.options.content, text);
  assert.equal(reply.options['blocks-file'], undefined);
});

test('@ai gets the tools that change notes, but not memory, schemas or renames', async () => {
  const source = block('@ai add a task for tomorrow');
  await report(source);
  await waitForReply(source);

  const names = ollama.chats[0].tools.map((tool: any) => tool.function.name);
  for (const name of [
    'get_page',
    'insert_blocks',
    'update_blocks',
    'update_page',
    'move_blocks',
    'remove_blocks',
    'remove_pages',
    'create_task',
    'create_page',
    'create_tag',
  ]) {
    assert.ok(names.includes(name), `${name} is offered`);
  }
  for (const name of [
    'remember',
    'forget',
    'update_tag',
    'create_property',
    'update_property_schema',
    'rename_page',
    'search_knowledge',
  ]) {
    assert.ok(!names.includes(name), `${name} stays in chats`);
  }
});

test('an @ai change waits on a card in the Inbox; Apply writes it, then the reply goes below the note', async () => {
  ollama.script = [
    { toolCalls: [{ name: 'insert_blocks', arguments: { page: 'AI Test', markdown: '- added by @ai' } }] },
    { content: 'Added the block.' },
  ];
  const events: string[] = [];
  const unsubscribe = w.rt.turns.eventLog(INBOX_CHAT_ID).subscribe((event) => {
    if (event.type === 'inbox.changed') events.push(String(event.data.state));
  });
  const source = block('@ai add a block saying hi');
  await report(source);
  let waiting: any;
  // The in-memory card can be visible before the asynchronous save announces it.
  for (let i = 0; i < 300; i++) {
    waiting = (await inbox()).find((job) => job.card);
    if (waiting && events.includes('waiting')) break;
    await pause();
  }
  assert.ok(waiting, 'the card shows in the Inbox');
  assert.equal(
    writes().filter((call) => call.options['dry-run'] !== true).length,
    0,
    'nothing is written before Apply (the card preview is a dry run)',
  );
  assert.ok(events.includes('waiting'), 'the panel is told, so it can open on the card');
  assert.equal((await w.api('POST', `/v1/approvals/${waiting.card.id}`, { decision: 'apply' })).status, 200);
  const reply = await waitForReply(source);
  unsubscribe();
  assert.equal(reply.options.content, 'Added the block.');
  assert.ok(
    writes().some((call) => call.options['target-page'] === 'AI Test' && call.options['dry-run'] !== true),
    'the approved change was written',
  );
  assert.equal(
    (await inbox()).some((job) => job.card),
    false,
    'the answered card leaves the Inbox',
  );
});

test('a rejected @ai change writes nothing but the reply', async () => {
  const doomed = block('a block to delete');
  ollama.script = [
    { toolCalls: [{ name: 'remove_blocks', arguments: { uuids: [doomed] } }] },
    { content: 'You kept it.' },
  ];
  const source = block('@ai delete the block above');
  await report(source);
  let waiting: any;
  for (let i = 0; i < 300 && !waiting; i++) {
    waiting = (await inbox()).find((job) => job.card);
    if (!waiting) await pause();
  }
  assert.ok(waiting);
  await w.api('POST', `/v1/approvals/${waiting.card.id}`, { decision: 'reject' });
  const reply = await waitForReply(source);
  assert.equal(reply.options.content, 'You kept it.');
  assert.equal(w.logseq.calls.filter((call) => call.command[0] === 'remove').length, 0);
});

test('a plain @ai answer has a regular chat history and never opens the panel', async () => {
  const beforeChats = (await w.api('GET', '/v1/chats')).json.chats.map((chat: any) => chat.id);
  const inboxEvents: string[] = [];
  const unsubscribe = w.rt.turns.eventLog(INBOX_CHAT_ID).subscribe((event) => {
    if (event.type === 'inbox.changed') inboxEvents.push(String(event.data.state));
  });
  const source = block('@ai keep a history');
  await report(source);
  await waitForReply(source);
  unsubscribe();

  const addedChat = (await w.api('GET', '/v1/chats')).json.chats.find((chat: any) => !beforeChats.includes(chat.id));
  assert.ok(addedChat, 'the answer can be inspected later as a chat');
  assert.ok(
    !inboxEvents.includes('waiting') && !inboxEvents.includes('draft'),
    'only a card or a draft opens the panel',
  );
  assert.deepEqual(await inbox(), [], 'nothing waits in the Inbox');
});

test('the prompt explains that the answer belongs below the source note', async () => {
  const source = block('@ai hello');
  await report(source);
  await waitForReply(source);

  const system = ollama.chats[0].messages.find((message: any) => message.role === 'system').content;
  assert.ok(system.includes(workerPrompt()));
  assert.match(ollama.chats[0].messages.at(-1).content, /<request>[\s\S]*@ai hello[\s\S]*<\/request>/);
});

test('the same note is answered once; editing it asks a new question', async () => {
  const source = block('@ai first');
  await report(source);
  await report(source);
  await waitForReply(source);
  assert.equal(writes().filter((call) => call.options['target-uuid'] === source).length, 1);

  ollama.script = [{ content: 'Second answer.' }];
  const entity = [...w.logseq.byId.values()].find((item) => item.uuid === source) as { title: string };
  entity.title = '@ai second';
  await report(source);
  for (let i = 0; i < 300 && writes().filter((call) => call.options['target-uuid'] === source).length < 2; i++) {
    await pause();
  }
  assert.equal(writes().filter((call) => call.options['target-uuid'] === source).length, 2);
});

test('AI-written blocks, old scans, and ordinary blocks do not start a new answer', async () => {
  const ai = { id: 49_999, uuid: uuid(49_999), title: 'ai', name: 'ai', ident: 'user.class/ai-x' };
  w.logseq.byId.set(ai.id, ai as never);
  const own = block('I was asked to @ai this', { tags: [ai.id] });
  const plain = block('nothing to do');
  block('@ai from before startup');
  await report(own, plain);
  await w.api('POST', '/v1/graph-events', { scan: true });
  await settled();

  assert.equal(ollama.chats.length, 0);
  assert.equal(writes().length, 0);
  assert.deepEqual(await inbox(), []);
});

test('with @ai off, changed notes are ignored', async () => {
  await w.api('POST', '/v1/settings', { worker: null });
  await report(block('@ai are you there?'));
  await settled();
  assert.equal(ollama.chats.length, 0);
  assert.equal(writes().length, 0);
});

test('nested @ai requests receive the surrounding page as well as the immediate parent', async () => {
  block('Surrounding information beyond the parent');
  const source = block('@ai summarize this page', { parent: 198 });
  await report(source);
  await waitForReply(source);
  const prompt = ollama.chats[0].messages.at(-1).content;
  assert.match(prompt, /Surrounding information beyond the parent/);
  assert.match(prompt, /Apples are red/);
});

test('turning off AI tags preserves the comment thread tag', async () => {
  await w.api('POST', '/v1/settings', { aiTagEnabled: false });
  try {
    const target = block('Comment target');
    const targetId = [...w.logseq.byId.values()].find((entity) => entity.uuid === target)?.id;
    const area = nextId;
    block('Comments', { parent: targetId, tags: [251] });
    const source = block('@ai explain this', { parent: area, tags: [250] });
    await report(source);
    const reply = await waitForReply(source);
    assert.equal(reply.options['update-tags'], '["Comment"]');
  } finally {
    await w.api('POST', '/v1/settings', { aiTagEnabled: true });
  }
});

test('an untagged reply mentioning @ai does not trigger another request', async () => {
  await w.api('POST', '/v1/settings', { aiTagEnabled: false });
  try {
    const text = 'Example with @ai in a reply';
    ollama.script = [{ content: text }];
    const source = block('@ai show a mention');
    await report(source);
    const reply = await waitForReply(source);
    assert.equal(reply.options['update-tags'], undefined);
    const written = [...w.logseq.byId.values()].find((entity) => entity.title === text);
    assert.ok(written?.uuid);
    await report(written.uuid);
    await settled();
    assert.equal(ollama.chats.length, 1);
  } finally {
    await w.api('POST', '/v1/settings', { aiTagEnabled: true });
  }
});
