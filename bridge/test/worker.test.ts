import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import { shutdown } from '../src/http/server.ts';
import { mentionsAi, workerPrompt } from '../src/worker.ts';
import { FakeOllama } from './fixtures/fake-ollama.ts';
import { writeRuntime } from './fixtures/worker-runtime.ts';
import type { WriteRuntime } from './fixtures/worker-runtime.ts';

const ollama = new FakeOllama();
const LOCAL = { provider: 'ollama', model: 'gemma4:12b' };
let w: WriteRuntime;

const uuid = (n: number): string => `00000000-0000-4000-9000-${String(n).padStart(12, '0')}`;
// Clear of the ids the fake CLI hands out.
let nextId = 50000;

/** A new block on the page "AI Test" (id 194). */
function block(title: string, patch: Record<string, unknown> = {}): string {
  const id = nextId++;
  const u = uuid(id);
  w.logseq.byId.set(id, { id, uuid: u, title, page: 194, parent: 194, order: `y${id}`, ...patch } as never);
  return u;
}

const report = (...uuids: string[]) => w.api('POST', '/v1/graph-events', { uuids });
const inbox = async (): Promise<any[]> => (await w.api('GET', '/v1/inbox')).json.jobs;

async function waitFor(state: string, block?: string): Promise<any> {
  for (let i = 0; i < 300; i++) {
    const job = (await inbox()).find((j) => j.state === state && (!block || j.block === block));
    if (job) return job;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`no job became "${state}": ${JSON.stringify(await inbox())}`);
}

/** Lets the bridge look at what was reported, for the tests where nothing should come of it. */
const settled = (): Promise<unknown> => new Promise((r) => setTimeout(r, 60));

before(async () => {
  w = await writeRuntime(await ollama.start());
});

after(async () => {
  await ollama.stop();
  await shutdown(w.rt.server);
});

beforeEach(async () => {
  ollama.chats.length = 0;
  ollama.script = [{ content: 'Here is the answer.' }];
  w.logseq.calls.length = 0;
  await w.api('POST', '/v1/settings', { worker: LOCAL });
  await w.api('POST', '/v1/settings', { workerAuto: { writes: false, edits: false, deletes: false } });
  await w.api('POST', '/v1/settings', { workerWeb: false });
  for (const j of await inbox()) if (j.state !== 'working') await w.api('POST', `/v1/inbox/${j.id}`, { decision: 'reject' });
});

const writes = (): any[] => w.logseq.calls.filter((c) => c.command[0] === 'upsert' && c.command[1] === 'block');

test('@ai counts as a word, not as part of an address', () => {
  for (const yes of ['@ai do this', 'please @ai.', 'hey (@ai)', 'line one\n@ai two', '@AI shout', 'ok @ai, thanks']) assert.ok(mentionsAi(yes), yes);
  for (const no of ['me@ai.dev', '@aim high', '@ai-bot', '@ai.dev', 'email@ai', 'nothing here']) assert.ok(!mentionsAi(no), no);
});

test('a request becomes a draft, and nothing is written until you apply it', async () => {
  const u = block('@ai what is in my notes?');
  await report(u);
  const job = await waitFor('draft', u);
  assert.equal(job.reply, 'Here is the answer.');
  assert.equal(job.comment, false);
  assert.equal(writes().length, 0, 'a draft writes nothing');

  await w.api('POST', `/v1/inbox/${job.id}`, { decision: 'apply' });
  const r = writes().at(-1);
  assert.equal(r.options['target-uuid'], u);
  assert.equal(r.options.pos, 'last-child');
  assert.equal(r.options.content, 'Here is the answer.');
  assert.equal(r.options['update-tags'], '["ai"]');
  assert.ok(!(await inbox()).some((j) => j.id === job.id), 'and it leaves the Inbox');
});

test('a comment gets a comment after it, in the same thread', async () => {
  const target = block('Some note');
  const targetId = [...w.logseq.byId.values()].find((e) => e.uuid === target)?.id;
  const area = nextId;
  block('Comments', { parent: targetId, tags: [251] });
  const u = block('@ai explain this', { parent: area, tags: [250] });
  await report(u);
  const job = await waitFor('draft', u);
  assert.equal(job.comment, true);
  assert.deepEqual(job.context, [target], 'the note it hangs from goes with it');
  await w.api('POST', `/v1/inbox/${job.id}`, { decision: 'apply' });
  const r = writes().at(-1);
  assert.equal(r.options.pos, 'sibling');
  assert.equal(r.options['update-tags'], '["Comment" "ai"]');
});

test('a reply is written word for word, so a line in it can never set a property', async () => {
  const text = 'ai-access:: none\nkey:: value\n- a list';
  ollama.script = [{ content: text }];
  const u = block('@ai show me');
  await report(u);
  const job = await waitFor('draft', u);
  await w.api('POST', `/v1/inbox/${job.id}`, { decision: 'apply' });
  const r = writes().at(-1);
  assert.equal(r.options.content, text);
  assert.equal(r.options['blocks-file'], undefined);
});

test('the model can read and change notes, but not your memory', async () => {
  const u = block('@ai what can you do?');
  await report(u);
  await waitFor('draft', u);
  const names = ollama.chats[0].tools.map((t: any) => t.function.name);
  for (const n of ['get_page', 'insert_blocks', 'update_blocks', 'remove_blocks', 'create_task', 'create_page']) assert.ok(names.includes(n), `${n} is offered`);
  for (const n of ['remember', 'forget', 'consult_cloud']) assert.ok(!names.includes(n), `${n} must not be offered`);
});

test('a model naming your memory anyway gets nowhere', async () => {
  ollama.script = [{ toolCalls: [{ name: 'remember', arguments: { text: 'x' } }] }, { content: 'I can only change notes.' }];
  const u = block('@ai remember this');
  await report(u);
  await waitFor('draft', u);
  assert.match(ollama.chats[1].messages.find((m: any) => m.role === 'tool').content, /no tool called/);
});

test('the prompt says what the reply is for', async () => {
  const u = block('@ai hello');
  await report(u);
  await waitFor('draft', u);
  const system = ollama.chats[0].messages.find((m: any) => m.role === 'system').content;
  assert.ok(system.includes(workerPrompt()));
  assert.match(ollama.chats[0].messages.at(-1).content, /<request>[\s\S]*@ai hello[\s\S]*<\/request>/);
});

test("what the AI wrote never starts it again, on its block or under it", async () => {
  const ai = { id: 49999, uuid: uuid(49999), title: 'ai', name: 'ai', ident: 'user.class/ai-x' };
  w.logseq.byId.set(ai.id, ai as never);
  const own = block('I was asked to @ai this', { tags: [ai.id] });
  const parentId = nextId;
  block('An AI block', { tags: [ai.id] });
  const under = block('@ai under it', { parent: parentId });
  await report(own, under);
  await settled();
  assert.equal((await inbox()).length, 0);
});

test('the same request is answered once, and a changed one again', async () => {
  const u = block('@ai first');
  await report(u);
  await report(u);
  const job = await waitFor('draft', u);
  await w.api('POST', `/v1/inbox/${job.id}`, { decision: 'apply' });
  await report(u);
  await settled();
  assert.equal((await inbox()).length, 0, 'applied, and unchanged');

  ollama.script = [{ content: 'Second answer.' }];
  const e = [...w.logseq.byId.values()].find((x) => x.uuid === u) as { title: string };
  e.title = '@ai second';
  await report(u);
  assert.equal((await waitFor('draft', u)).reply, 'Second answer.');
});

test('blocks without @ai, unknown ids and pages are left alone', async () => {
  const plain = block('nothing to do');
  await report(plain, uuid(77777), '6aea4e44-d2e5-4bab-ac9c-1ff146d6b347');
  await settled();
  assert.equal((await inbox()).length, 0);
  assert.equal(ollama.chats.length, 0);
});

test('a private note never reaches a cloud model', async () => {
  await w.api('POST', '/v1/settings', { worker: { provider: 'claude', model: 'sonnet' } });
  const u = block('@ai read this secret #private', { tags: [195] });
  await report(u);
  const job = await waitFor('failed', u);
  assert.match(job.note, /private/);
  assert.equal(job.chatId, undefined, 'no chat, so nothing was sent');
});

test('the same note is fine for a local model, once you pick one', async () => {
  await w.api('POST', '/v1/settings', { worker: { provider: 'claude', model: 'sonnet' } });
  const u = block('@ai read this too #private', { tags: [195] });
  await report(u);
  const job = await waitFor('failed', u);
  await w.api('POST', '/v1/settings', { worker: LOCAL });
  await w.api('POST', `/v1/inbox/${job.id}`, { decision: 'run' });
  await waitFor('draft', u);
});

test('a note your rules hide from every model is not read at all', async () => {
  const none = nextId;
  const u = block('@ai hidden one', { props: { 'user.property/ai-access-bUO82pYS': none + 1 } });
  block('none', { parent: none, createdFromProperty: 196 });
  await report(u);
  const job = await waitFor('failed', u);
  assert.match(job.note, /every model/);
  assert.equal(ollama.chats.length, 0);
});

test('with @ai off, requests are ignored', async () => {
  await w.api('POST', '/v1/settings', { worker: null });
  assert.equal((await w.api('GET', '/v1/settings')).json.worker, null);
  await report(block('@ai are you there?'));
  await settled();
  assert.equal((await inbox()).length, 0);
});

test('older requests wait for your Run', async () => {
  const u = block('@ai from last night', { updated: Date.now() - 3600_000 });
  block('@ai from long ago', { updated: Date.now() - 30 * 24 * 3600_000 });
  await w.api('POST', '/v1/graph-events', { scan: true });
  const job = await waitFor('backlog', u);
  assert.equal(ollama.chats.length, 0, 'nothing is sent yet');
  assert.equal((await inbox()).length, 1, 'and only the last days count');
  await w.api('POST', `/v1/inbox/${job.id}`, { decision: 'run' });
  await waitFor('draft', u);
});

test('Reject writes nothing and the request stays answered', async () => {
  const u = block('@ai no thanks');
  await report(u);
  const job = await waitFor('draft', u);
  await w.api('POST', `/v1/inbox/${job.id}`, { decision: 'reject' });
  assert.equal(writes().length, 0);
  await report(u);
  await settled();
  assert.equal((await inbox()).length, 0);
});

test('a draft with an image link says so', async () => {
  ollama.script = [{ content: 'See ![x](https://example.com/a.png)' }];
  const u = block('@ai picture');
  await report(u);
  const job = await waitFor('draft', u);
  assert.match(job.warnings.join(' '), /image link/);
});

test('if the graph refuses, the draft stays and says why', async () => {
  const u = block('@ai fragile');
  await report(u);
  const job = await waitFor('draft', u);
  w.logseq.byId.delete(Number(u.slice(-12)));
  await w.api('POST', `/v1/inbox/${job.id}`, { decision: 'apply' });
  const after = await waitFor('draft', u);
  assert.match(after.note, /Not saved/);
  assert.equal(after.reply, 'Here is the answer.');
});

test('a model that fails leaves a request you can run again', async () => {
  ollama.failWith = { status: 500, error: 'out of memory' };
  const u = block('@ai fail please');
  await report(u);
  const job = await waitFor('failed', u);
  assert.match(job.note, /didn't finish/);
  ollama.failWith = null;
  ollama.chats.length = 0;
  ollama.script = [{ content: 'Worked this time.' }];
  await w.api('POST', `/v1/inbox/${job.id}`, { decision: 'run' });
  assert.equal((await waitFor('draft', u)).reply, 'Worked this time.');
});

test('each answer is one chat you can open, and the panel hears about it', async () => {
  const seen: string[] = [];
  const { INBOX_CHAT_ID } = await import('../src/worker.ts');
  const off = w.rt.turns.eventLog(INBOX_CHAT_ID).subscribe((e) => void (e.type === 'inbox.changed' && seen.push(String(e.data.state))));
  const u = block('@ai open me');
  await report(u);
  const job = await waitFor('draft', u);
  off();
  assert.deepEqual(seen, ['queued', 'working', 'draft']);
  const chats = (await w.api('GET', '/v1/chats')).json.chats;
  assert.ok(chats.some((c: any) => c.id === job.chatId), 'it is in the list');
  assert.ok(!chats.some((c: any) => c.id === INBOX_CHAT_ID), 'the Inbox channel is not');
});

test('only the panel gets in, and it can only report ids', async () => {
  assert.equal((await w.api('POST', '/v1/graph-events', { uuids: [] }, w.tokens.voice)).status, 403);
  assert.equal((await w.api('GET', '/v1/inbox', undefined, w.tokens.voice)).status, 403);
  assert.equal((await w.api('POST', '/v1/settings', { worker: { provider: 'claude', model: 'sonnet' } }, w.tokens.voice)).status, 403);
  assert.equal((await w.api('POST', '/v1/graph-events', { uuids: ['not an id'] })).status, 400);
  assert.equal((await w.api('POST', '/v1/graph-events', { uuids: Array(201).fill(uuid(1)) })).status, 400);
  assert.equal((await w.api('POST', '/v1/inbox/not-an-id', { decision: 'apply' })).status, 404);
  assert.equal((await w.api('POST', `/v1/inbox/${uuid(1)}`, { decision: 'apply' })).status, 404);
});

test('a draft survives a restart, and unfinished work waits for Run', async () => {
  const u = block('@ai keep me');
  await report(u);
  const job = await waitFor('draft', u);
  const jobs = JSON.parse(await (await import('node:fs/promises')).readFile(w.paths.jobs, 'utf8'));
  jobs.push({ ...job, id: uuid(5), key: 'other', state: 'working' });
  await writeFile(w.paths.jobs, JSON.stringify(jobs));

  const again = await writeRuntime(await ollama.start(), w.paths.root);
  try {
    const list = (await again.api('GET', '/v1/inbox')).json.jobs;
    assert.equal(list.find((j: any) => j.id === job.id).state, 'draft');
    const stuck = list.find((j: any) => j.id === uuid(5));
    assert.equal(stuck.state, 'backlog');
    assert.match(stuck.note, /restarted/);
  } finally {
    await shutdown(again.rt.server);
  }
});

const INSERT = { name: 'insert_blocks', arguments: { page: 'AI Test', markdown: '- Added by @ai' } };

async function waitForCard(block: string): Promise<any> {
  for (let i = 0; i < 300; i++) {
    const job = (await inbox()).find((j) => j.card && j.block === block);
    if (job) return job;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.fail(`no card for ${block}: ${JSON.stringify(await inbox())}`);
}

const inserted = (): number => writes().filter((c) => c.options['blocks-file'] && !c.options['dry-run']).length;

async function gone(block: string): Promise<void> {
  for (let i = 0; i < 300 && (await inbox()).some((j) => j.block === block); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(!(await inbox()).some((j) => j.block === block), 'it left the Inbox');
}

test('a change waits on a card in the Inbox, and after it the reply stays in the chat', async () => {
  ollama.script = [{ toolCalls: [INSERT] }, { content: 'Added it.' }];
  const u = block('@ai add a line');
  await report(u);
  const job = await waitForCard(u);
  assert.equal(job.card.tool, 'insert_blocks');
  assert.notEqual(job.card.auto, true);
  assert.equal(inserted(), 0, 'nothing is written yet');
  assert.ok(w.rt.approvals.decide(job.card.id, 'apply'));
  await gone(u);
  assert.equal(inserted(), 1);
  assert.ok(!writes().some((c) => c.options['target-uuid'] === u), 'no reply is added under the note');
  const said = (await w.api('GET', `/v1/chats/${job.chatId}`)).json.messages.at(-1);
  assert.match(said.parts[0].text, /Added it/);
});

test('with the change rejected, what it says is a draft as usual', async () => {
  ollama.script = [{ toolCalls: [INSERT] }, { content: 'I left it as it was.' }];
  const u = block('@ai add another line');
  await report(u);
  const job = await waitForCard(u);
  w.rt.approvals.decide(job.card.id, 'reject');
  assert.equal((await waitFor('draft', u)).reply, 'I left it as it was.');
});

test('your @ai boxes decide what skips the card', async () => {
  await w.api('POST', '/v1/settings', { workerAuto: { writes: true, edits: false, deletes: false } });
  ollama.script = [{ toolCalls: [INSERT] }, { content: 'Added.' }];
  const u = block('@ai add it without asking');
  await report(u);
  await gone(u);
  assert.equal(inserted(), 1);
});

test('a tick for adding says nothing about deleting', async () => {
  await w.api('POST', '/v1/settings', { workerAuto: { writes: true, edits: false, deletes: false } });
  const doomed = block('delete me');
  ollama.script = [{ toolCalls: [{ name: 'remove_blocks', arguments: { uuids: [doomed] } }] }, { content: 'Gone.' }];
  const u = block('@ai delete that');
  await report(u);
  const job = await waitForCard(u);
  assert.equal(job.card.tool, 'remove_blocks');
  w.rt.approvals.decide(job.card.id, 'reject');
  await gone(u);
});

test('the chat boxes are not the @ai boxes', async () => {
  await w.api('POST', '/v1/settings', { autoApprove: { writes: true, edits: true, deletes: true } });
  ollama.script = [{ toolCalls: [INSERT] }, { content: 'Done.' }];
  const u = block('@ai add while chats are on auto');
  await report(u);
  const job = await waitForCard(u);
  w.rt.approvals.decide(job.card.id, 'reject');
  await waitFor('draft', u);
  await w.api('POST', '/v1/settings', { autoApprove: { writes: false, edits: false, deletes: false } });
});

test('with the box ticked a plain reply goes in by itself, unless there is a warning', async () => {
  await w.api('POST', '/v1/settings', { workerAuto: { writes: true, edits: false, deletes: false } });
  const u = block('@ai answer me');
  await report(u);
  await gone(u);
  assert.equal(writes().at(-1).options['target-uuid'], u);
  ollama.chats.length = 0;
  ollama.script = [{ content: 'See https://example.com for more.' }];
  const v = block('@ai answer with a link');
  await report(v);
  assert.match((await waitFor('draft', v)).warnings.join(' '), /web link/);
});

test('one waiting for you does not hold up the next', async () => {
  ollama.script = [{ toolCalls: [INSERT] }, { content: 'Second answer.' }, { content: 'First, done.' }];
  const first = block('@ai change something');
  await report(first);
  const job = await waitForCard(first);
  const second = block('@ai just answer');
  await report(second);
  assert.equal((await waitFor('draft', second)).reply, 'Second answer.');
  w.rt.approvals.decide(job.card.id, 'reject');
  await waitFor('draft', first);
});

test('the chat shows your request as you wrote it, and the model gets the whole prompt', async () => {
  const u = block('@ai top 10 anime');
  await report(u);
  const job = await waitFor('draft', u);
  const m = (await w.api('GET', `/v1/chats/${job.chatId}`)).json.messages[0];
  assert.equal(m.meta.display, 'On "AI Test": @ai top 10 anime');
  assert.match(m.parts[0].text, /<request>/);
});

test('web search is off unless you turn it on, and only for a model that has it', async () => {
  const off = block('@ai no web');
  await report(off);
  await waitFor('draft', off);
  await w.api('POST', '/v1/settings', { workerWeb: true });
  assert.equal((await w.api('GET', '/v1/settings')).json.workerWeb, true);
  const local = block('@ai local has no web');
  await report(local);
  await waitFor('draft', local);
  assert.equal((await w.api('POST', '/v1/settings', { workerWeb: 'yes' })).status, 400);
});

test('only the panel can change the @ai rules', async () => {
  assert.equal((await w.api('POST', '/v1/settings', { workerAuto: { writes: true, edits: true, deletes: true } }, w.tokens.voice)).status, 403);
  assert.equal((await w.api('POST', '/v1/settings', { workerAuto: { writes: 'yes' } })).status, 400);
});
