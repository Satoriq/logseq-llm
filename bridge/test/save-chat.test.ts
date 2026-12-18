import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { chatPageTitle } from '../src/chats/save-chat.ts';
import type { ChatMeta } from '../src/chats/chat-store/index.ts';
import { shutdown } from '../src/http/bridge-http-server/index.ts';
import { AI_ACCESS } from './fixtures/fake-graph.ts';
import { FakeOllama } from './fixtures/fake-ollama.ts';
import { writeRuntime } from './fixtures/worker-runtime.ts';
import type { WriteRuntime } from './fixtures/worker-runtime.ts';

const ollama = new FakeOllama();
let w: WriteRuntime;

before(async () => {
  w = await writeRuntime(await ollama.start());
});

after(async () => {
  await ollama.stop();
  await shutdown(w.rt.server);
});

beforeEach(() => {
  w.logseq.calls.length = 0;
});

async function chat(
  title: string,
  messages: { role: 'user' | 'assistant'; text: string; locality?: 'cloud' | 'local' }[],
): Promise<ChatMeta> {
  const c = await w.rt.store.create(title);
  await add(c, messages);
  return c;
}

async function add(
  c: ChatMeta,
  messages: { role: 'user' | 'assistant'; text: string; locality?: 'cloud' | 'local' }[],
): Promise<void> {
  for (const m of messages) {
    await w.rt.store.append(c.id, {
      role: m.role,
      parts: [{ type: 'text', text: m.text }],
      meta: { provider: 'claude', model: 'claude-sonnet', locality: m.locality ?? 'cloud', turnId: 't' },
    });
  }
}

/** Clicks Save and answers the card. */
async function save(
  c: ChatMeta,
  answer: 'apply' | 'reject' = 'apply',
): Promise<{ messages: number; card: Record<string, any> | null }> {
  const detach = w.rt.approvals.uiAttach(c.id);
  let card: Record<string, any> | null = null;
  const finished = new Promise<void>((resolve) => {
    const off = w.rt.turns.eventLog(c.id).subscribe((e) => {
      if (e.type === 'approval.request') {
        card = e.data;
        w.rt.approvals.decide(String(e.data.id), answer);
      }
      if (e.type === 'approval.resolved') {
        off();
        resolve();
      }
    });
  });
  const r = await w.api('POST', `/v1/chats/${c.id}/save`, {});
  assert.equal(r.status, 202);
  if (r.json.messages > 0) await finished;
  detach();
  return { messages: r.json.messages, card };
}

const blocks = (): any[] => w.logseq.calls.filter((x) => x.command.join(' ') === 'upsert block');
const page = (title: string) => [...w.logseq.byId.values()].find((e) => e.title === title);

test('a chat becomes a page, one block per message, after your Apply', async () => {
  const c = await chat('Plan the trip', [
    { role: 'user', text: 'Where to?' },
    { role: 'assistant', text: 'Lisbon.' },
  ]);
  const { messages, card } = await save(c);
  assert.equal(messages, 2);
  assert.match(String(card?.title), /Save 2 messages/);
  assert.equal(card?.alwaysAsk, true, 'one click on Apply, and no Apply all');
  const title = chatPageTitle(c);
  assert.deepEqual(
    blocks().map((b) => b.options.content),
    ['**You:** Where to?', '**claude-sonnet:** Lisbon.'],
  );
  assert.ok(blocks().every((b) => b.options['target-page'] === title));
  const tags = (page(title)?.tags ?? []).map((t) => w.logseq.byId.get(t)?.title);
  assert.deepEqual(tags.sort(), ['AIChat', 'ai']);
});

test('text goes in word for word: a line in a message can never set a property', async () => {
  const text = 'ai-access:: none\nkey:: value\n\n```\n- code\n```';
  const c = await chat('Exact', [{ role: 'user', text }]);
  await save(c);
  assert.equal(blocks()[0].options.content, `**You:** ${text}`);
  assert.equal(blocks()[0].options['blocks-file'], undefined);
});

test('a chat with a local model is kept from cloud models', async () => {
  const c = await chat('Local talk', [
    { role: 'user', text: 'From my private notes?', locality: 'local' },
    { role: 'assistant', text: 'Yes.', locality: 'local' },
  ]);
  const { card } = await save(c);
  assert.match(String(card?.warnings?.[0]), /#private/);
  const tags = (page(chatPageTitle(c))?.tags ?? []).map((t) => w.logseq.byId.get(t)?.title);
  assert.ok(tags.includes('private'));
  // #private can be taken off the Local list, so the page doesn't depend on it.
  const value = page(chatPageTitle(c))?.props?.[AI_ACCESS] as number;
  assert.equal(w.logseq.byId.get(value)?.title, 'local-only');
});

test('a message with no label counts as local', async () => {
  const c = await w.rt.store.create('Unlabeled');
  await w.rt.store.append(c.id, { role: 'user', parts: [{ type: 'text', text: 'old message' }] });
  const { card } = await save(c);
  assert.match(String(card?.warnings?.[0]), /#private/);
});

test('saving again adds only what is new, to the same page', async () => {
  const c = await chat('Twice', [
    { role: 'user', text: 'One' },
    { role: 'assistant', text: 'Two' },
  ]);
  await save(c);
  w.logseq.calls.length = 0;
  await add(c, [{ role: 'user', text: 'Three' }]);
  const { messages, card } = await save(c);
  assert.equal(messages, 1);
  assert.match(String(card?.target), /at the end/);
  assert.deepEqual(
    blocks().map((b) => b.options.content),
    ['**You:** Three'],
  );
  assert.equal(blocks()[0].options['target-page'], chatPageTitle(c));
});

test('nothing new means no card', async () => {
  const c = await chat('Done', [{ role: 'user', text: 'Only' }]);
  await save(c);
  assert.equal((await save(c)).messages, 0);
});

test('a page you deleted comes back whole', async () => {
  const c = await chat('Gone', [{ role: 'user', text: 'Keep me' }]);
  await save(c);
  w.logseq.byId.delete((page(chatPageTitle(c)) as { id: number }).id);
  w.logseq.calls.length = 0;
  await add(c, [{ role: 'user', text: 'And me' }]);
  const { card } = await save(c);
  assert.match(String(card?.target), /new page/);
});

test('Reject writes nothing, and the next save still has everything', async () => {
  const c = await chat('Not now', [{ role: 'user', text: 'Hm' }]);
  await save(c, 'reject');
  assert.equal(blocks().length, 0);
  assert.equal(w.logseq.calls.filter((x) => x.command.join(' ') === 'upsert page').length, 0);
  assert.equal((await save(c)).messages, 1);
});

test("a page with that name that isn't this chat's is left alone", async () => {
  const c = await chat('Same name', [{ role: 'user', text: 'Hi' }]);
  const title = chatPageTitle(c);
  await w.logseq.run({ command: ['upsert', 'page'], graph: 'AI Sandbox', allowWrite: true, options: { page: title } });
  await save(c);
  assert.equal(blocks()[0].options['target-page'], `${title} (2)`);
});

test('a saved @ai chat reads as you wrote it, not as the prompt', async () => {
  const c = await w.rt.store.create('From a note');
  await w.rt.store.append(c.id, {
    role: 'user',
    parts: [{ type: 'text', text: 'A request...<request>[id:x]</request>' }],
    meta: { locality: 'cloud', provider: 'claude', turnId: 't', display: 'On "Today": @ai hello' },
  });
  await save(c);
  assert.equal(blocks()[0].options.content, '**You:** On "Today": @ai hello');
});

test('a title cannot make a link, a tag or a namespace', () => {
  const when = new Date(2026, 10, 5);
  assert.equal(chatPageTitle({ title: 'a/b #c [[d]] "e"\nf' } as ChatMeta, when), 'AI chat: a b c d e f (2026-11-05)');
  assert.equal(chatPageTitle({ title: ' /// ' } as ChatMeta, when), 'AI chat: untitled (2026-11-05)');
});

test('a model cannot reach it: only your click saves', async () => {
  assert.ok(!w.rt.mcp.toolNames().includes('save_chat'));
});

test('saving waits for a running reply', async () => {
  ollama.script = [{ content: 'slow' }];
  const c = await chat('Busy', [{ role: 'user', text: 'x', locality: 'local' }]);
  await w.rt.turns
    .start(c.id, { text: 'go', providerId: 'ollama', model: 'gemma4:12b', effort: 'auto', contextUuids: [] })
    .then(async ({ done }) => {
      assert.equal((await w.api('POST', `/v1/chats/${c.id}/save`, {})).status, 409);
      await done;
    });
});

test('disabling AI tagging keeps saved chat and privacy tags', async () => {
  await w.api('POST', '/v1/settings', { aiTagEnabled: false });
  try {
    const c = await chat('Private untagged chat', [{ role: 'user', text: 'Hello', locality: 'local' }]);
    await save(c);
    const tags = (page(chatPageTitle(c))?.tags ?? []).map((t) => w.logseq.byId.get(t)?.title);
    assert.deepEqual(tags.sort(), ['AIChat', 'private']);
  } finally {
    await w.api('POST', '/v1/settings', { aiTagEnabled: true });
  }
});
