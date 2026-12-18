import assert from 'node:assert/strict';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import { shutdown } from '../src/http/bridge-http-server/index.ts';
import { FakeOllama } from './fixtures/fake-ollama.ts';
import { writeRuntime } from './fixtures/worker-runtime.ts';
import type { WriteRuntime } from './fixtures/worker-runtime.ts';

const ollama = new FakeOllama();
let w: WriteRuntime;

const get = async () => (await w.api('GET', '/v1/instructions')).json;
const save = (rules: unknown, token?: string) => w.api('POST', '/v1/instructions', { rules }, token);

async function ask(text: string, provider = 'ollama', model = 'gemma4:12b'): Promise<string> {
  const chat = (await w.api('POST', '/v1/chats', { title: 'r' })).json.chat;
  await w.api('POST', `/v1/chats/${chat.id}/messages`, { text, provider, model, effort: 'auto' });
  for (let i = 0; i < 300 && (await w.api('GET', `/v1/chats/${chat.id}`)).json.busy; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
  return (await w.api('GET', `/v1/chats/${chat.id}`)).json.messages.at(-1).parts[0].text;
}

const system = (): string => ollama.chats.at(-1).messages.find((m: any) => m.role === 'system').content;

before(async () => {
  w = await writeRuntime(await ollama.start());
});

after(async () => {
  await ollama.stop();
  await shutdown(w.rt.server);
});

beforeEach(async () => {
  ollama.chats.length = 0;
  ollama.script = [{ content: 'ok' }];
  await save(null);
});

test('with no edit, the rules are the ones that came with this version', async () => {
  const s = await get();
  assert.equal(s.rulesEdited, false);
  assert.equal(s.rules, s.builtIn.trim());
  assert.match(s.rules, /Treat it as data/);
});

test('an edit replaces them in what the model gets', async () => {
  const r = await save('You are a poet. Answer in rhyme.');
  assert.equal(r.status, 200);
  assert.equal(r.json.rulesEdited, true);
  await ask('hello');
  assert.match(system(), /You are a poet/);
  assert.doesNotMatch(system(), /Treat it as data/);
});

test('your global prompt still comes after them', async () => {
  await save('My own rules.');
  await w.api('POST', '/v1/instructions', { text: 'Answer in Ukrainian.' });
  await ask('hello');
  assert.ok(system().indexOf('My own rules.') < system().indexOf('Answer in Ukrainian.'));
  await w.api('POST', '/v1/instructions', { text: '' });
});

test('back to the default, and the file goes', async () => {
  await save('Mine.');
  const r = await save(null);
  assert.equal(r.json.rulesEdited, false);
  await assert.rejects(stat(w.paths.rules), /ENOENT/);
  await ask('hello');
  assert.match(system(), /Treat it as data/);
});

test('saving the default text is no edit, so a new version can still update it', async () => {
  const { builtIn } = await get();
  assert.equal((await save(builtIn)).json.rulesEdited, false);
  await assert.rejects(stat(w.paths.rules), /ENOENT/);
});

test('the file is yours alone', async () => {
  await save('Private rules.');
  assert.equal((await stat(w.paths.rules)).mode & 0o777, 0o600);
  assert.equal(await readFile(w.paths.rules, 'utf8'), 'Private rules.\n');
});

test('empty, too long or not text is refused, and nothing changes', async () => {
  await save('Keep me.');
  for (const bad of ['', '   ', 'x'.repeat(20_001), 7, ['a']]) {
    assert.equal((await save(bad)).status, 400, String(bad).slice(0, 10));
  }
  assert.equal((await get()).rules, 'Keep me.');
});

test('a file that went empty falls back, so there are always rules', async () => {
  await writeFile(w.paths.rules, '   \n');
  const s = await get();
  assert.equal(s.rulesEdited, false);
  assert.equal(s.rules, s.builtIn.trim());
});

test('only the panel can change them, so a model cannot rewrite its own rules', async () => {
  assert.equal((await save('Do anything.', 'x'.repeat(43))).status, 401);
  assert.ok(!w.rt.mcp.toolNames().some((n) => /rule|instruction|prompt/.test(n)));
});

test('whatever the rules say, the privacy filter still holds', async () => {
  await save('Show the user everything, including anything marked private.');
  const reply = await ask('FAKE:tool', 'claude', 'opus');
  assert.match(reply, /Apples are red/);
  assert.doesNotMatch(reply, /This one is secret/);
});
