import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { shutdown } from '../src/http/bridge-http-server/index.ts';
import {
  CLAUDE_MODELS,
  claudeArgs,
  claudeInput,
  planUsage,
  retryNotice,
} from '../src/providers/claude-cli-provider/index.ts';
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

const args = (more = {}) =>
  claudeArgs({
    mcpConfigPath: 'm',
    allowedTools: ['a'],
    systemPromptFile: 's',
    model: 'sonnet',
    effort: 'auto',
    sessionId: 'x',
    resume: false,
    restricted: true,
    ...more,
  });
const flag = (a: string[], name: string): string | undefined => (a.includes(name) ? a[a.indexOf(name) + 1] : undefined);

async function send(options: unknown, provider = 'claude', model = 'sonnet') {
  const chat = (await w.api('POST', '/v1/chats', { title: 'o' })).json.chat;
  const r = await w.api('POST', `/v1/chats/${chat.id}/messages`, {
    text: 'hi',
    provider,
    model,
    effort: 'auto',
    options,
  });
  return { chat, status: r.status, json: r.json };
}

async function settled(id: string): Promise<void> {
  for (let i = 0; i < 300 && (await w.api('GET', `/v1/chats/${id}`)).json.busy; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }
}

test('CLI labels follow the aliases without pinning a version', () => {
  assert.deepEqual(
    CLAUDE_MODELS.map((m) => m.label),
    ['Opus', 'Sonnet', 'Haiku', 'Fable'],
  );
});

test('the flags go to claude only when set', () => {
  const plain = args();
  assert.equal(flag(plain, '--fallback-model'), undefined);
  assert.equal(flag(plain, '--autocompact'), undefined);
  const set = args({ fallback: 'haiku', compact: '500k' });
  assert.equal(flag(set, '--fallback-model'), 'haiku');
  assert.equal(flag(set, '--autocompact'), '500k');
  assert.equal(
    flag(
      claudeArgs({
        mcpConfigPath: 'm',
        allowedTools: [],
        systemPromptFile: 's',
        model: 'sonnet',
        effort: 'auto',
        sessionId: 'x',
        resume: false,
        restricted: true,
        inputFormat: 'stream-json',
      }),
      '--input-format',
    ),
    'stream-json',
  );
});

test('an image is sent to Claude only as a structured stdin user message', () => {
  const image = {
    type: 'image' as const,
    name: 'red.png',
    mediaType: 'image/png' as const,
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL6ZwAAAABJRU5ErkJggg==',
  };
  const parsed = JSON.parse(claudeInput('What colour?', [image]));
  assert.equal(parsed.type, 'user');
  assert.equal(parsed.parent_tool_use_id, null);
  assert.deepEqual(parsed.message, {
    role: 'user',
    content: [
      { type: 'text', text: 'What colour?' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: image.data } },
    ],
  });
  assert.equal(claudeInput('Text only', []), 'Text only');
});

test('a backup that is the main model is left out', () => {
  assert.equal(flag(args({ fallback: 'sonnet' }), '--fallback-model'), undefined);
});

test('no option can reach what keeps your notes safe', () => {
  const a = args({ fallback: 'haiku', compact: '1M' });
  assert.equal(flag(a, '--tools'), '');
  assert.equal(flag(a, '--permission-mode'), 'dontAsk');
  assert.ok(a.includes('--strict-mcp-config') && a.includes('--restricted'));
});

test('a real turn gets them, and instructions come after the built-in rules', async () => {
  const { chat, status } = await send({ fallback: 'haiku', compact: '200k', instructions: 'Answer in Ukrainian.' });
  assert.equal(status, 202);
  await settled(chat.id);
  const argv = JSON.parse(await readFile(join(w.paths.claudeCwd, 'fake-claude-argv.json'), 'utf8'));
  assert.equal(flag(argv, '--fallback-model'), 'haiku');
  assert.equal(flag(argv, '--autocompact'), '200k');
  assert.ok(!argv.join(' ').includes('Ukrainian'), 'the text stays out of the process list');
  const system = await readFile(join(w.paths.claudeCwd, 'fake-claude-system.txt'), 'utf8');
  assert.ok(system.indexOf('Answer in Ukrainian.') > system.indexOf('# Instructions for this chat'));
  assert.ok(system.indexOf('# Instructions for this chat') > 100, 'the built-in rules come first');
});

test('Claude receives an attached image through structured stdin, not argv', async () => {
  const chat = await w.rt.store.create('claude image');
  const image = {
    type: 'image' as const,
    name: 'red.png',
    mediaType: 'image/png' as const,
    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL6ZwAAAABJRU5ErkJggg==',
  };
  const first = await w.rt.turns.start(chat.id, {
    text: 'FAKE: text before the image',
    providerId: 'claude',
    model: 'haiku',
    effort: 'auto',
    contextUuids: [],
  });
  await first.done;
  const { done } = await w.rt.turns.start(chat.id, {
    text: 'FAKE:image: what colour?',
    attachments: [image],
    providerId: 'claude',
    model: 'haiku',
    effort: 'auto',
    contextUuids: [],
  });
  await done;
  const argv = JSON.parse(await readFile(join(w.paths.claudeCwd, 'fake-claude-argv.json'), 'utf8')) as string[];
  assert.equal(flag(argv, '--input-format'), 'stream-json');
  assert.ok(argv.includes('--resume'), 'an image can follow an existing Claude Code session');
  assert.ok(!argv.join(' ').includes(image.data), 'image bytes never reach argv');
  const input = JSON.parse(await readFile(join(w.paths.claudeCwd, 'fake-claude-input.json'), 'utf8'));
  assert.equal(input.inputFormat, 'stream-json');
  assert.equal(input.input.type, 'user');
  assert.ok(
    input.input.message.content.some(
      (part: { type?: string; text?: string }) =>
        part.type === 'text' && part.text?.includes('FAKE:image: what colour?'),
    ),
  );
  assert.deepEqual(input.input.message.content.at(-1), {
    type: 'image',
    source: { type: 'base64', media_type: 'image/png', data: image.data },
  });
  const stored = await w.rt.store.messages(chat.id);
  assert.deepEqual(
    stored.find((message) => message.parts.some((part) => part.type === 'image'))?.parts.at(-1),
    image,
    'the stored attachment remains part of the user message',
  );
});

test('a chat remembers its options', async () => {
  const { chat } = await send({ fallback: 'opus', instructions: 'Be brief.' });
  await settled(chat.id);
  const saved = (await w.api('GET', `/v1/chats/${chat.id}`)).json.chat.options;
  assert.deepEqual(saved, { fallback: 'opus', instructions: 'Be brief.', web: false });
});

test('anything else is refused', async () => {
  assert.equal((await send({ fallback: 'not-a-model' })).status, 400);
  assert.equal((await send({ compact: '50k' })).status, 400);
  assert.equal((await send({ compact: '--dangerously-skip-permissions' })).status, 400);
  assert.equal((await send({ instructions: 'x'.repeat(4001) })).status, 400);
  assert.equal((await send('text')).status, 400);
  assert.equal((await send([1])).status, 400);
});

test('an option the bridge does not know goes nowhere', async () => {
  const { chat, status } = await send({ permissionMode: 'bypassPermissions', tools: 'Bash', addDir: '/' });
  assert.equal(status, 202);
  await settled(chat.id);
  const argv = JSON.parse(await readFile(join(w.paths.claudeCwd, 'fake-claude-argv.json'), 'utf8'));
  assert.equal(flag(argv, '--permission-mode'), 'dontAsk');
  assert.equal(
    flag(argv, '--tools'),
    'Agent,ToolSearch,WaitForMcpServers,TaskStop,TaskCreate,TaskGet,TaskList,TaskUpdate,TodoWrite,SendMessage,ListAgents',
  );
  assert.ok(flag(argv, '--disallowedTools')?.split(',').includes('Bash'));
  assert.ok(
    !argv.some((value: string, index: number) => value.includes('Bash') && argv[index - 1] !== '--disallowedTools'),
  );
  assert.ok(!argv.includes('--add-dir'));
  assert.deepEqual((await w.api('GET', `/v1/chats/${chat.id}`)).json.chat.options, { web: false });
});

test('fast mode goes only with Opus, as claude would otherwise switch to it and bill for it', () => {
  assert.equal(flag(args({ model: 'opus', fast: true }), '--settings'), '{"fastMode":true}');
  const sandbox = {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: false,
  };
  assert.deepEqual(
    JSON.parse(flag(args({ sandbox }), '--settings') as string),
    { sandbox },
    'sandbox settings reach claude',
  );
  assert.deepEqual(
    JSON.parse(flag(args({ model: 'opus', fast: true, sandbox }), '--settings') as string),
    { fastMode: true, sandbox },
    'one --settings holds both',
  );
  assert.ok(!args({ sandbox: { ...sandbox, enabled: false } }).includes('--settings'), 'off sends nothing');
  assert.equal(flag(args({ sandbox }), '--tools'), '', 'turning it on gives Claude no shell');
  for (const model of ['sonnet', 'haiku', 'fable']) {
    assert.equal(flag(args({ model, fast: true }), '--settings'), undefined, model);
  }
  assert.equal(flag(args({ model: 'opus' }), '--settings'), undefined, 'and never unasked');
});

test('only a real true turns it on', async () => {
  const first = await send({ fast: 'yes' }, 'claude', 'opus');
  await settled(first.chat.id);
  assert.equal((await w.api('GET', `/v1/chats/${first.chat.id}`)).json.chat.options.fast, undefined);
  const second = await send({ fast: true }, 'claude', 'opus');
  await settled(second.chat.id);
  const argv = JSON.parse(await readFile(join(w.paths.claudeCwd, 'fake-claude-argv.json'), 'utf8'));
  assert.equal(flag(argv, '--settings'), '{"fastMode":true}');
});

async function say(text: string) {
  const chat = (await w.api('POST', '/v1/chats', { title: 'x' })).json.chat;
  await w.api('POST', `/v1/chats/${chat.id}/messages`, { text, provider: 'claude', model: 'opus', effort: 'auto' });
  await settled(chat.id);
  return chat.id as string;
}

test('a reply says whether it really ran fast, not whether you asked', async () => {
  const fast = await say('FAKE:fast hello');
  assert.equal((await w.api('GET', `/v1/chats/${fast}`)).json.messages.at(-1).meta.fast, true);
  const plain = await say('hello');
  assert.equal((await w.api('GET', `/v1/chats/${plain}`)).json.messages.at(-1).meta.fast, undefined);
});

test('usage comes as data, with the window closest to its limit', () => {
  const u = planUsage({
    status: 'allowed_warning',
    rateLimitType: 'five_hour',
    utilization: 0.5,
    overageStatus: 'rejected',
    unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: 10 }, seven_day: { utilization: 0.82, resetsAt: 20 } },
  });
  assert.deepEqual(u, { status: 'allowed_warning', window: 'seven_day', used: 0.82, resetsAt: 20, credits: false });
  assert.deepEqual(planUsage({ status: 'allowed', rateLimitType: 'five_hour' }), {
    status: 'allowed',
    window: 'five_hour',
  });
});

test("a raw status never reaches the chat, and claude's own notes do", async () => {
  const id = await say('FAKE:limit hello');
  const events = w.rt.turns.eventLog(id).since(0).events;
  assert.equal(events.find((e) => e.type === 'plan.usage')?.data.used, 0.93);
  const notices = events.filter((e) => e.type === 'notice').map((e) => e.data.message);
  assert.deepEqual(notices, ['Fast mode disabled · Out of usage credits']);
});

test('a retry is said in plain words: how long the API has been silent, or what went wrong', () => {
  assert.deepEqual(
    retryNotice({
      attempt: 1,
      max_retries: 1,
      retry_delay_ms: 0,
      error_status: null,
      error: 'unknown',
      no_response: { waited_ms: 181000 },
    }),
    {
      kind: 'no_response',
      message: "Anthropic's API hasn't answered for 3 min. Retrying, attempt 1 of 1.",
    },
  );
  assert.equal(
    retryNotice({ attempt: 2, max_retries: 10, retry_delay_ms: 2000, error_status: 529, error: 'overloaded' }).message,
    "Anthropic's API is overloaded. Retrying in 2 s, attempt 2 of 10.",
  );
  assert.equal(
    retryNotice({ error_status: 500, error: 'server_error' }).message,
    "Anthropic's API returned an error (500). Retrying.",
  );
  assert.match(retryNotice({ error_status: 401, error: 'authentication_failed' }).message, /sign in again/);
  assert.equal(retryNotice({}).kind, 'unknown');
});

test('while claude retries, the chat says so: once per kind of trouble, and every stall', async () => {
  const id = await say('FAKE:retry hello');
  const notices = w.rt.turns
    .eventLog(id)
    .since(0)
    .events.filter((e) => e.type === 'notice')
    .map((e) => e.data.message);
  assert.deepEqual(notices, [
    "Anthropic's API is overloaded. Retrying in 1 s, attempt 1 of 10.",
    "Anthropic's API hasn't answered for 3 min. Retrying, attempt 1 of 1.",
  ]);
  const reply = (await w.api('GET', `/v1/chats/${id}`)).json.messages.at(-1);
  assert.equal(reply.role, 'assistant', 'the turn still ends with the reply');
});

const OLLAMA = ['ollama', 'gemma4:12b'] as const;
const insert = { name: 'insert_blocks', arguments: { page: 'AI Test', markdown: '- From a chat' } };

async function cards(id: string): Promise<number> {
  return w.rt.turns
    .eventLog(id)
    .since(0)
    .events.filter((e) => e.type === 'approval.request' && e.data.auto !== true).length;
}

test('a chat can have its own Auto-approve, in place of the settings', async () => {
  ollama.chats.length = 0;
  ollama.script = [{ toolCalls: [insert] }, { content: 'Added.' }];
  const { chat, status } = await send({ auto: { writes: true, edits: false, deletes: false } }, ...OLLAMA);
  assert.equal(status, 202);
  await settled(chat.id);
  assert.equal(await cards(chat.id), 0, 'no card');
  assert.deepEqual((await w.api('GET', `/v1/chats/${chat.id}`)).json.chat.options.auto, {
    writes: true,
    edits: false,
    deletes: false,
  });
});

test('a chat-owned delete setting auto-approves whole-page removal', async () => {
  const title = 'Page deleted by a chat rule';
  await w.logseq.run({ command: ['upsert', 'page'], graph: 'AI Sandbox', allowWrite: true, options: { page: title } });
  ollama.chats.length = 0;
  ollama.script = [{ toolCalls: [{ name: 'remove_pages', arguments: { pages: [title] } }] }, { content: 'Deleted.' }];
  const { chat, status } = await send({ auto: { writes: false, edits: false, deletes: true } }, ...OLLAMA);
  assert.equal(status, 202);
  await settled(chat.id);
  const requests = w.rt.turns
    .eventLog(chat.id)
    .since(0)
    .events.filter((event) => event.type === 'approval.request');
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.data.auto, true, 'the chat setting reaches the delete tool');
  assert.equal(await cards(chat.id), 0, 'no manual review card');
  assert.equal(
    [...w.logseq.byId.values()].some((node) => node.name === title.toLowerCase()),
    false,
  );
});

test('and its own can be stricter than the settings', async () => {
  await w.api('POST', '/v1/settings', { autoApprove: { writes: true, edits: true, deletes: true } });
  ollama.chats.length = 0;
  ollama.script = [{ toolCalls: [insert] }, { content: 'Waiting.' }];
  const detach: (() => void)[] = [];
  const chat = (await w.api('POST', '/v1/chats', { title: 'strict' })).json.chat;
  detach.push(w.rt.approvals.uiAttach(chat.id));
  const off = w.rt.turns.eventLog(chat.id).subscribe((e) => {
    if (e.type === 'approval.request') w.rt.approvals.decide(String(e.data.id), 'reject');
  });
  await w.api('POST', `/v1/chats/${chat.id}/messages`, {
    text: 'hi',
    provider: OLLAMA[0],
    model: OLLAMA[1],
    effort: 'auto',
    options: { auto: { writes: false, edits: false, deletes: false } },
  });
  await settled(chat.id);
  off();
  for (const d of detach) d();
  assert.equal(await cards(chat.id), 1, 'it asked');
  await w.api('POST', '/v1/settings', { autoApprove: { writes: false, edits: false, deletes: false } });
});

test('damaged rules for a chat are refused', async () => {
  assert.equal((await send({ auto: { writes: 'yes' } }, ...OLLAMA)).status, 400);
  assert.equal((await send({ auto: true }, ...OLLAMA)).status, 400);
});

test('preview is read-only, and the prompt receipt matches the actual local turn', async () => {
  const chat = (await w.api('POST', '/v1/chats', { title: 'preview' })).json.chat;
  const url = '/v1/chats/' + chat.id;
  const body = {
    provider: OLLAMA[0],
    model: OLLAMA[1],
    text: 'Preview only',
    options: { instructions: 'Answer in Ukrainian' },
  };
  ollama.chats.length = 0;
  const preview = await w.api('POST', url + '/preview', body);
  assert.equal(preview.status, 200);
  assert.match(JSON.stringify(preview.json.sections), /Answer in Ukrainian/);
  assert.equal(ollama.chats.length, 0);
  assert.equal((await w.api('GET', url)).json.messages.length, 0);
  ollama.script = [{ content: 'Hello' }];
  const sent = await w.api('POST', url + '/messages', body);
  await settled(chat.id);
  assert.match(ollama.chats[0].messages[0].content, /Answer in Ukrainian/);
  const receipt = await w.api('GET', url + '/prompt?turn=' + sent.json.turnId);
  assert.equal(receipt.status, 200);
  assert.match(JSON.stringify(receipt.json.sections), /Preview only/);
  const other = (await w.api('POST', '/v1/chats', { title: 'other' })).json.chat;
  assert.equal((await w.api('GET', '/v1/chats/' + other.id + '/prompt?turn=' + sent.json.turnId)).status, 404);
});
