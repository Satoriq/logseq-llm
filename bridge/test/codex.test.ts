import assert from 'node:assert/strict';
import { access, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { createRuntime } from '../src/application/bridge-runtime/index.ts';
import type { Graph, Runtime } from '../src/application/bridge-runtime/index.ts';
import { loadOrCreateTokens } from '../src/security/token-authentication/index.ts';
import type { Tokens } from '../src/security/token-authentication/index.ts';
import { codexArgs, modelsFromCatalog } from '../src/providers/codex-cli-provider/index.ts';
import { dataPaths, defaultConfig, ensureDataDirs, mergeConfig } from '../src/configuration/bridge-configuration/index.ts';
import type { DataPaths } from '../src/configuration/bridge-configuration/index.ts';
import type { BridgeEvent } from '../src/chats/chat-event-log/index.ts';
import { GraphReader } from '../src/graph/graph-reader/index.ts';
import { shutdown } from '../src/http/bridge-http-server/index.ts';
import { MemoryPage } from '../src/memory/memory-page/index.ts';
import { Policy } from '../src/policy/privacy-policy/index.ts';
import { LogseqCli } from '../src/tools/logseq-cli/index.ts';
import { GraphGuard, readTools } from '../src/tools/graph-read-tools.ts';
import type { ToolDef } from '../src/tools/tool-contracts/index.ts';
import { FakeLogseq } from './fixtures/fake-graph.ts';

const FAKE = fileURLToPath(new URL('./fixtures/fake-codex.mjs', import.meta.url));
let rt: Runtime;
let paths: DataPaths;
let tokens: Tokens;

before(async () => {
  paths = dataPaths(await mkdtemp(join(tmpdir(), 'lsai-codex-')));
  await ensureDataDirs(paths);
  tokens = await loadOrCreateTokens(paths.tokens);
  const config = mergeConfig(defaultConfig(), { graph: 'AI Sandbox', codexBin: FAKE, logseqBin: FAKE });
  const fake = new FakeLogseq();
  const reader = new GraphReader({ run: fake.run, graph: 'AI Sandbox' });
  const policy = new Policy({ deny: [], allow: [] });
  const guard = new GraphGuard({ graph: 'AI Sandbox', serverList: fake.serverList });
  const graph: Graph = {
    cli: new LogseqCli({ bin: FAKE, writeGraphs: [], timeoutMs: 1000, concurrency: 1 }),
    reader,
    policy,
    guard,
    tools: readTools({ reader, policy, ensureGraph: () => guard.ensure() }),
  };
  const getPage = graph.tools.find((tool) => tool.name === 'get_page') as ToolDef;
  graph.memory = new MemoryPage({ title: 'AI Test', read: (locality) => getPage.run({ title: 'AI Test', depth: 2, include_ids: true }, { locality }) });
  process.env.OPENAI_API_KEY = 'sk-should-never-reach-codex';
  rt = await createRuntime({ config, paths, tokens, graph });
  await rt.listen(0);
});

after(async () => {
  delete process.env.OPENAI_API_KEY;
  await shutdown(rt.server);
});

async function turn(chatId: string, text: string, context: string[] = [], web = false): Promise<BridgeEvent[]> {
  const events: BridgeEvent[] = [];
  const off = rt.turns.eventLog(chatId).subscribe((event) => events.push(event));
  const { done } = await rt.turns.start(chatId, { text, providerId: 'codex', model: 'default', effort: 'medium', contextUuids: context, ...(web ? { web: true } : {}) });
  await done;
  off();
  return events;
}

const textOf = (events: BridgeEvent[]): string => events.filter((event) => event.type === 'text.delta').map((event) => String(event.data.text)).join('');
const fakeFile = (name: string): Promise<string> => readFile(join(paths.codexCwd, name), 'utf8');
const configValue = (argv: string[], prefix: string): string | undefined => argv.filter((_value, index) => argv[index - 1] === '-c' || argv[index - 1] === '--config').find((value) => value.startsWith(prefix));

test('Codex runs as an ephemeral, filtered cloud turn with only the bridge MCP tools', async () => {
  const chat = await rt.store.create('codex');
  const events = await turn(chat.id, 'hello FAKE:tool FAKE:thinking');
  const text = textOf(events);
  assert.match(text, /Hello from fake Codex/);
  assert.match(text, /tools=14/);
  assert.match(text, /Apples are red/);
  assert.ok(!text.includes('secret'), 'private notes never reach a cloud Codex turn');
  assert.ok(events.some((event) => event.type === 'thinking.delta' && String(event.data.text).includes('inspect')));
  assert.ok(events.some((event) => event.type === 'tool.start' && event.data.name === 'get_page'), 'the MCP runner supplies the step');
  assert.ok(events.some((event) => event.type === 'tool.end' && event.data.ok === true));
  assert.equal(events.at(-1)?.data.stopReason, 'end');

  const argv = JSON.parse(await fakeFile('fake-codex-argv.json')) as string[];
  for (const value of ['exec', '--json', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check']) assert.ok(argv.includes(value), value);
  assert.ok(argv.includes('--approve-for-me'));
  assert.ok(!argv.includes('--sandbox'), 'automatic review already selects Codex\'s workspace-write sandbox');
  for (const feature of ['shell_tool', 'browser_use', 'computer_use', 'image_generation']) assert.ok(argv.includes(feature), feature);
  assert.ok(!argv.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.ok(!argv.includes('--model'), "the default model stays the user's current Codex CLI model");
  assert.match(String(configValue(argv, 'mcp_servers.lsq.url=')), /127\.0\.0\.1.*\/mcp/);
  assert.match(String(configValue(argv, 'mcp_servers.lsq.enabled_tools=')), /get_page/);
  assert.match(String(configValue(argv, 'web_search=')), /disabled/);
  assert.match(String(configValue(argv, 'model_reasoning_effort=')), /medium/);
  const mcp = JSON.parse(await fakeFile('fake-codex-mcp.json')) as { token: string };
  assert.ok(!argv.join(' ').includes(mcp.token), 'the MCP token is never put on the command line');

  const env = JSON.parse(await fakeFile('fake-codex-env.json')) as string[];
  assert.ok(!env.includes('OPENAI_API_KEY'), 'an API key in the bridge environment never reaches Codex');
  assert.ok(env.includes('LOGSEQ_AI_MCP_TOKEN'), 'only the per-turn MCP token is given to Codex');
  assert.equal(rt.mcp.sessions.size, 0, 'the MCP token is revoked once the turn ends');
  const prompt = await fakeFile('fake-codex-prompt.txt');
  assert.match(prompt, /<bridge_instructions>/);
  assert.match(prompt, /<memory>/);
  assert.ok(!prompt.includes('secret'));
  assert.equal((await rt.store.get(chat.id))?.claudeSessionId, undefined, 'Codex stores no resumable CLI session in chat metadata');
});

test('Codex runs native web search only while the globe is on', async () => {
  const chat = await rt.store.create('codex web');
  const events = await turn(chat.id, 'FAKE:web', [], true);
  assert.ok(events.some((event) => event.type === 'tool.start' && event.data.name === 'web_search'));
  assert.ok(events.some((event) => event.type === 'tool.end' && event.data.callId === 'web-1' && event.data.ok === true));
  const argv = JSON.parse(await fakeFile('fake-codex-argv.json')) as string[];
  assert.match(String(configValue(argv, 'web_search=')), /live/);
  const prompt = await fakeFile('fake-codex-prompt.txt');
  assert.match(prompt, /Web search: on/);
});

test('Codex receives deliberate images as short-lived local files', async () => {
  const chat = await rt.store.create('codex image');
  const image = {
    type: 'image' as const,
    name: 'pixel.png',
    mediaType: 'image/png' as const,
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL6ZwAAAABJRU5ErkJggg==',
  };
  const { done } = await rt.turns.start(chat.id, { text: 'Describe this.', attachments: [image], providerId: 'codex', model: 'default', effort: 'auto', contextUuids: [] });
  await done;
  const argv = JSON.parse(await fakeFile('fake-codex-argv.json')) as string[];
  const at = argv.indexOf('--image');
  assert.ok(at !== -1, 'Codex gets its documented image flag');
  const path = argv[at + 1] as string;
  assert.match(path, /\/run\/image-[0-9a-f-]+-0\.png$/);
  assert.equal(await access(path).then(() => true, () => false), false, 'the temporary image is removed when the turn settles');
  const stored = await rt.store.messages(chat.id);
  assert.deepEqual(stored[0]?.parts.at(-1), image, 'the attachment is part of the chat and deletes with it');
});

test('Codex rejects an unexpected built-in tool before it can become a bridge capability', async () => {
  const chat = await rt.store.create('bad-tool');
  const started = Date.now();
  const events = await turn(chat.id, 'FAKE:badtool');
  assert.ok(Date.now() - started < 8_000, 'the child is stopped rather than waiting');
  assert.match(String(events.find((event) => event.type === 'error')?.data.message), /unexpected built-in item/);
  assert.equal(events.at(-1)?.data.stopReason, 'error');
});

test('cancelling a Codex turn stops its local CLI process', async () => {
  const chat = await rt.store.create('cancel');
  const events: BridgeEvent[] = [];
  rt.turns.eventLog(chat.id).subscribe((event) => events.push(event));
  const { done } = await rt.turns.start(chat.id, { text: 'FAKE:hang', providerId: 'codex', model: 'default', effort: 'auto', contextUuids: [] });
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(rt.turns.cancel(chat.id), true);
  await done;
  assert.equal(events.at(-1)?.data.stopReason, 'cancelled');
});

test('Codex arguments constrain MCP and avoid unsupported model aliases', () => {
  const args = codexArgs({ bridgeUrl: 'http://127.0.0.1:47615', allowedTools: ['get_page'], model: 'default', effort: 'auto', web: true });
  assert.ok(args.includes('--disable') && args.includes('shell_tool'));
  assert.ok(args.includes('--approve-for-me'));
  assert.ok(!args.includes('--sandbox'), 'Codex rejects --sandbox together with --approve-for-me');
  assert.ok(!args.includes('--dangerously-bypass-approvals-and-sandbox'));
  assert.ok(!args.includes('--model'));
  assert.match(String(configValue(args, 'web_search=')), /live/);
  assert.ok(args.some((arg) => arg.includes('bearer_token_env_var')), 'the argument names an environment variable, never the token value');
  const withImage = codexArgs({ bridgeUrl: 'http://127.0.0.1:47615', allowedTools: [], model: 'default', effort: 'auto', web: false, imagePaths: ['/private/tmp/pixel.png'] });
  assert.deepEqual(withImage.slice(withImage.indexOf('--image'), withImage.indexOf('--image') + 2), ['--image', '/private/tmp/pixel.png']);
});

test('Codex catalog offers only listed models and their supported effort levels', async () => {
  const models = await rt.turns.providers().find((provider) => provider.id === 'codex')?.models();
  assert.deepEqual(models?.map((model) => model.id), ['default', 'gpt-6-luna', 'gpt-5.5']);
  assert.deepEqual(models?.find((model) => model.id === 'gpt-6-luna')?.efforts, ['auto', 'low', 'medium', 'high', 'xhigh', 'max']);
  assert.deepEqual(models?.find((model) => model.id === 'gpt-5.5')?.efforts, ['auto', 'off', 'low', 'high', 'ultra']);
  assert.ok(!models?.some((model) => model.id === 'hidden-model'));
});

test('Codex turns map Off to the CLI none setting and keep Ultra intact', () => {
  const off = codexArgs({ bridgeUrl: 'http://127.0.0.1:47615', allowedTools: [], model: 'gpt-5.5', effort: 'off', web: false });
  const ultra = codexArgs({ bridgeUrl: 'http://127.0.0.1:47615', allowedTools: [], model: 'gpt-5.5', effort: 'ultra', web: false });
  assert.match(String(configValue(off, 'model_reasoning_effort=')), /none/);
  assert.match(String(configValue(ultra, 'model_reasoning_effort=')), /ultra/);
  assert.ok(ultra.includes('--model') && ultra.includes('gpt-5.5'));
});

test('Codex catalog parsing falls back safely on malformed data', () => {
  assert.deepEqual(modelsFromCatalog('not json'), []);
  assert.deepEqual(modelsFromCatalog('{"models":[{"slug":"bad model","visibility":"list"}]}'), []);
});

test('Codex gets the attached page on every message: it replays only typed text, never earlier pages', async () => {
  const chat = await rt.store.create('codex-context-twice');
  const context = ['a558ac4e-ae05-43f3-af22-f167c5f56975'];
  await turn(chat.id, 'first question', context);
  assert.match(await fakeFile('fake-codex-prompt.txt'), /<context>[\s\S]*Apples are red[\s\S]*<\/context>/);
  await turn(chat.id, 'follow-up', context);
  const second = await fakeFile('fake-codex-prompt.txt');
  assert.match(second, /<context>[\s\S]*Apples are red[\s\S]*<\/context>/, 'Codex re-reads the whole chat each time, so it must get the page again');
});
