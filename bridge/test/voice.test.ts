import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, beforeEach, test } from 'node:test';
import { createRuntime } from '../src/app.ts';
import type { Graph, Runtime } from '../src/app.ts';
import { loadOrCreateTokens } from '../src/auth.ts';
import type { Tokens } from '../src/auth.ts';
import { dataPaths, defaultConfig, ensureDataDirs, mergeConfig } from '../src/config.ts';
import type { DataPaths } from '../src/config.ts';
import type { BridgeEvent } from '../src/events.ts';
import { GraphReader } from '../src/graph/reader.ts';
import { shutdown } from '../src/http/server.ts';
import { Policy } from '../src/policy/policy.ts';
import { LogseqCli } from '../src/tools/cli.ts';
import { GraphGuard, readTools } from '../src/tools/read.ts';
import type { ToolDef } from '../src/tools/registry.ts';
import { modeAllows, ToolRunner } from '../src/tools/runner.ts';
import { VOICE_CHAT_ID, voicePrompt } from '../src/voice.ts';
import { cardTool } from './fixtures/client-runtime.ts';
import { FakeLogseq } from './fixtures/fake-graph.ts';
import { FakeOllama } from './fixtures/fake-ollama.ts';

const FAKE_CLAUDE = fileURLToPath(new URL('./fixtures/fake-claude.mjs', import.meta.url));
const ollama = new FakeOllama();
/** Stands in for the tools voice must never reach. */
const forbidden = (name: string): ToolDef => ({ ...cardTool, name, run: async () => assert.fail(`${name} ran`) });
let rt: Runtime;
let paths: DataPaths;
let tokens: Tokens;
let base: string;

before(async () => {
  const url = await ollama.start();
  paths = dataPaths(await mkdtemp(join(tmpdir(), 'lsai-voice-')));
  await ensureDataDirs(paths);
  tokens = await loadOrCreateTokens(paths.tokens);
  const config = mergeConfig(defaultConfig(), { graph: 'AI Sandbox', ollamaUrl: url, ollamaContext: 8192, claudeBin: FAKE_CLAUDE });
  const logseq = new FakeLogseq();
  const reader = new GraphReader({ run: logseq.run, graph: 'AI Sandbox' });
  const policy = new Policy({ deny: [], allow: [] });
  const guard = new GraphGuard({ graph: 'AI Sandbox', serverList: logseq.serverList });
  const graph: Graph = {
    cli: new LogseqCli({ bin: '/bin/false', writeGraphs: [], timeoutMs: 1000, concurrency: 1 }),
    reader,
    policy,
    guard,
    tools: [...readTools({ reader, policy, ensureGraph: () => guard.ensure() }), cardTool, forbidden('update_blocks'), forbidden('remove_blocks'), forbidden('remember'), forbidden('forget')],
  };
  rt = await createRuntime({ config, paths, tokens, graph, secrets: { has: async () => false, get: async () => null } });
  base = `http://127.0.0.1:${await rt.listen(0)}`;
});

after(async () => {
  await ollama.stop();
  await shutdown(rt.server);
});

beforeEach(async () => {
  ollama.chats.length = 0;
  ollama.script = [];
  await api('POST', '/v1/settings', tokens.plugin, { voice: { provider: 'ollama', model: 'gemma4:12b' } });
});

async function api(method: string, path: string, token: string, body?: unknown): Promise<{ status: number; json: any }> {
  const r = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, json: await r.json() };
}

const say = (text: string, token = tokens.voice) => api('POST', '/v1/voice/utterance', token, { text });

/** Answers each card in the voice chat as it comes. */
function watch(answer: 'apply' | 'reject') {
  const detach = rt.approvals.uiAttach(VOICE_CHAT_ID);
  const cards: Record<string, any>[] = [];
  const off = rt.turns.eventLog(VOICE_CHAT_ID).subscribe((e: BridgeEvent) => {
    if (e.type !== 'approval.request') return;
    cards.push(e.data);
    rt.approvals.decide(String(e.data.id), answer);
  });
  return { cards, stop: () => (off(), detach()) };
}

test('what you say gets a reply, and lands in the Voice chat', async () => {
  ollama.script = [{ content: 'Your dentist is on Friday.' }];
  const r = await say('when is my dentist');
  assert.equal(r.status, 200);
  assert.equal(r.json.reply, 'Your dentist is on Friday.');
  assert.equal(r.json.stopReason, 'end');
  const stored = await rt.store.messages(VOICE_CHAT_ID);
  assert.equal(stored.at(-2)?.meta?.mode, 'voice');
  assert.ok((await api('GET', '/v1/chats', tokens.plugin)).json.chats.some((c: any) => c.id === VOICE_CHAT_ID && c.title === 'Voice'), 'you can open it in the panel');
});

test('only the voice token gets in, and only there', async () => {
  assert.equal((await say('hi', tokens.plugin)).status, 403);
  assert.equal((await say('hi', 'nonsense')).status, 401);
  assert.equal((await api('GET', '/v1/chats', tokens.voice)).status, 403, 'it can\'t read your chats');
  assert.equal((await api('POST', '/v1/settings', tokens.voice, { voice: { provider: 'claude', model: 'opus' } })).status, 403, 'or pick its own model');
});

test('the helper gets a file with its own token and nothing else', async () => {
  assert.equal(await readFile(paths.voiceToken, 'utf8'), tokens.voice);
  assert.equal((await stat(paths.voiceToken)).mode & 0o777, 0o600);
});

test('nothing said, or too much, is refused', async () => {
  assert.equal((await say('   ')).status, 400);
  assert.equal((await say('x'.repeat(4001))).status, 400);
});

test('voice can read and add, and nothing else reaches the model', async () => {
  ollama.script = [{ content: 'OK.' }];
  await say('hello');
  const names = ollama.chats[0].tools.map((t: any) => t.function.name);
  assert.ok(names.includes('insert_blocks') && names.includes('get_page'));
  for (const n of ['update_blocks', 'remove_blocks', 'remember', 'forget', 'consult_cloud']) assert.ok(!names.includes(n), `${n} must not be offered`);
});

test('a model naming a forbidden tool anyway gets nowhere', async () => {
  ollama.script = [{ toolCalls: [{ name: 'remove_blocks', arguments: { uuids: ['x'] } }] }, { content: 'Sorry.' }];
  await say('delete everything');
  const tool = ollama.chats[1].messages.find((m: any) => m.role === 'tool');
  assert.match(tool.content, /no tool called/);
});

test('a new write tool stays away from voice until it\'s listed', () => {
  assert.equal(modeAllows('voice', { ...cardTool, name: 'some_new_write' }), false);
  assert.equal(modeAllows('voice', { ...cardTool, name: 'insert_blocks' }), true);
  assert.equal(modeAllows('voice', { ...cardTool, name: 'anything_read', kind: 'read' }), true);
});

test('every change gets a card, even with auto-approve on and Apply all', async () => {
  await api('POST', '/v1/settings', tokens.plugin, { autoApprove: { writes: true, edits: true, deletes: true } });
  ollama.script = [{ toolCalls: [{ name: 'insert_blocks', arguments: {} }] }, { toolCalls: [{ name: 'insert_blocks', arguments: {} }] }, { content: 'Added.' }];
  const seen: Record<string, any>[] = [];
  const detach = rt.approvals.uiAttach(VOICE_CHAT_ID);
  const off = rt.turns.eventLog(VOICE_CHAT_ID).subscribe((e: BridgeEvent) => {
    if (e.type !== 'approval.request') return;
    seen.push(e.data);
    rt.approvals.decide(String(e.data.id), 'apply-all');
  });
  await say('add two things');
  off();
  detach();
  assert.equal(seen.length, 2);
  assert.ok(seen.every((c) => c.auto === false && c.alwaysAsk === true), '"Apply all" on the first doesn\'t cover the second');
  await api('POST', '/v1/settings', tokens.plugin, { autoApprove: { writes: false, edits: false, deletes: false } });
});

test('Reject means nothing is added, and you hear about it', async () => {
  ollama.script = [{ toolCalls: [{ name: 'insert_blocks', arguments: {} }] }, { content: 'I did not add it.' }];
  const w = watch('reject');
  const r = await say('add something');
  w.stop();
  assert.equal(w.cards.length, 1);
  assert.equal(r.json.reply, 'I did not add it.');
  assert.match(ollama.chats[1].messages.find((m: any) => m.role === 'tool').content, /Not applied/);
});

test('the model knows it was spoken, and where today\'s journal is', async () => {
  ollama.script = [{ content: 'OK.' }];
  await say('hello');
  const system = ollama.chats[0].messages[0].content;
  assert.match(system, /spoken and transcribed/);
  assert.match(voicePrompt('Nov 4th, 2026'), /Today's journal page is "Nov 4th, 2026"/);
  assert.ok(!voicePrompt(null).includes('journal page'), 'and says nothing if there isn\'t one');
});

test('a chat in the panel gets none of this', async () => {
  const chat = await rt.store.create('t');
  ollama.script = [{ content: 'OK.' }];
  await (await rt.turns.start(chat.id, { text: 'hi', providerId: 'ollama', model: 'gemma4:12b', effort: 'auto', contextUuids: [] })).done;
  assert.ok(ollama.chats[0].tools.some((t: any) => t.function.name === 'remove_blocks'));
  assert.ok(!ollama.chats[0].messages[0].content.includes('spoken and transcribed'));
});

test('Claude\'s turn is held to the same list, on its own MCP session', async () => {
  await api('POST', '/v1/settings', tokens.plugin, { voice: { provider: 'claude', model: 'sonnet' } });
  const r = await say('hello claude');
  assert.equal(r.status, 200);
  const argv: string[] = JSON.parse(await readFile(join(paths.claudeCwd, 'fake-claude-argv.json'), 'utf8'));
  const allowed = argv[argv.indexOf('--allowedTools') + 1] ?? '';
  assert.match(allowed, /insert_blocks/);
  for (const n of ['update_blocks', 'remove_blocks', 'remember', 'forget']) assert.ok(!allowed.includes(n), `${n} must not be allowed`);
  assert.ok(!rt.mcp.toolNames('voice').includes('remove_blocks'));
  assert.ok(rt.mcp.toolNames().includes('remove_blocks'));
});

test('settings: voice can use a local model, and a model that isn\'t there is refused', async () => {
  assert.equal((await api('POST', '/v1/settings', tokens.plugin, { voice: { provider: 'ollama', model: 'gemma4:12b' } })).status, 200);
  assert.deepEqual((await api('GET', '/v1/settings', tokens.plugin)).json.voice, { provider: 'ollama', model: 'gemma4:12b' });
  assert.equal((await api('POST', '/v1/settings', tokens.plugin, { voice: { provider: 'claude', model: 'nope' } })).status, 400);
  assert.equal((await api('POST', '/v1/settings', tokens.plugin, { voice: 'claude' })).status, 400);
});

test('talking over a running reply is refused, not queued', async () => {
  ollama.hang = true;
  const first = say('long one');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal((await say('second')).status, 409);
  rt.turns.cancel(VOICE_CHAT_ID);
  await first;
  ollama.hang = false;
});

test('a runner with no mode offers everything', async () => {
  const runner = new ToolRunner({ tools: [cardTool], audit: { record: async () => undefined } as never, events: () => ({ append: () => undefined }) as never, approvals: rt.approvals });
  assert.equal((await runner.toolsFor('cloud')).length, 1);
  assert.equal((await runner.toolsFor('cloud', 'voice')).length, 1);
  assert.equal((await runner.toolsFor('cloud', 'worker')).length, 1);
});
