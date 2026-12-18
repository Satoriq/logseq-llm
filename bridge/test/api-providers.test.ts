import { apiCatalog } from '../src/providers/api-provider/catalog.ts';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { AuditLog } from '../src/observability/audit-log/index.ts';
import type { StoredMessage } from '../src/chats/chat-store/index.ts';
import { API_PROVIDER_IDS, defaultConfig, mergeConfig } from '../src/configuration/bridge-configuration/index.ts';
import { EventLog } from '../src/chats/chat-event-log/index.ts';
import { GraphReader } from '../src/graph/graph-reader/index.ts';
import { Policy } from '../src/policy/privacy-policy/index.ts';
import { API_PRESETS, ApiProvider } from '../src/providers/api-provider/index.ts';
import type { ApiPreset } from '../src/providers/api-provider/index.ts';
import { OpenRouterModelCatalog } from '../src/providers/openrouter-catalog/index.ts';
import type { Effort, ProviderEvent } from '../src/providers/provider-types.ts';
import { isEffort } from '../src/providers/provider-utils.ts';
import { GraphGuard, readTools } from '../src/tools/graph-read-tools.ts';
import { ToolRunner } from '../src/tools/tool-runner/index.ts';
import { FakeApi } from './fixtures/fake-api.ts';
import { FakeLogseq, sampleEntities } from './fixtures/fake-graph.ts';

const KEY = 'sk-test-secret-key-1234567890';
const api = new FakeApi();
let url: string;
let runner: ToolRunner;
let auditFile: string;

before(async () => {
  url = await api.start();
  auditFile = join(await mkdtemp(join(tmpdir(), 'lsai-api-')), 'audit.jsonl');
  const logseq = new FakeLogseq();
  const reader = new GraphReader({ run: logseq.run, graph: 'AI Sandbox' });
  const policy = new Policy({ deny: [], allow: [] });
  const guard = new GraphGuard({ graph: 'AI Sandbox', serverList: logseq.serverList });
  const log = new EventLog('e');
  runner = new ToolRunner({
    tools: readTools({ reader, policy, ensureGraph: () => guard.ensureGraphOpen() }),
    audit: new AuditLog(auditFile),
    events: () => log,
  });
});

after(() => api.stop());
beforeEach(() => api.reset());

const preset = (id: string): ApiPreset => {
  const selectedPreset = API_PRESETS.find((providerPreset) => providerPreset.id === id) as ApiPreset;
  return {
    ...selectedPreset,
    url,
    modelCatalog:
      id === 'openrouter'
        ? new OpenRouterModelCatalog(`${url}/models`)
        : apiCatalog(id as Parameters<typeof apiCatalog>[0], `${url}/models`),
  };
};

function provider(id: string, over: { key?: string | null; extraModels?: string[]; context?: string } = {}) {
  const key = over.key === undefined ? KEY : over.key;
  return new ApiProvider({
    preset: preset(id),
    secrets: { has: async () => key !== null, get: async () => key },
    runner,
    systemPrompt: async () => 'SYSTEM PROMPT',
    renderContext: async () => over.context ?? '',
    ...(over.extraModels ? { extraModels: over.extraModels } : {}),
  });
}

const user = (text: string, extra = {}): StoredMessage => ({
  id: text,
  role: 'user',
  ts: 0,
  parts: [{ type: 'text', text }],
  meta: { locality: 'cloud', ...extra },
});
const pictured = (): StoredMessage => ({
  id: 'pictured',
  role: 'user',
  ts: 0,
  parts: [
    { type: 'text', text: 'What is in this image?' },
    {
      type: 'image',
      name: 'pixel.png',
      mediaType: 'image/png',
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL6ZwAAAABJRU5ErkJggg==',
    },
  ],
  meta: { locality: 'cloud' },
});

async function run(
  id: string,
  model: string,
  effort: Effort = 'auto',
  opts: { messages?: StoredMessage[]; signal?: AbortSignal; context?: string } = {},
) {
  const events: ProviderEvent[] = [];
  const result = await provider(id, opts.context === undefined ? {} : { context: opts.context }).runTurn({
    chatId: 'c',
    turnId: 't',
    messages: opts.messages ?? [user('hello')],
    model,
    effort,
    web: false,
    signal: opts.signal ?? new AbortController().signal,
    emit: (e) => events.push(e),
  });
  const text = events.flatMap((e) => (e.type === 'text.delta' ? [e.text] : [])).join('');
  return { result, events, text, notices: events.flatMap((e) => (e.type === 'notice' ? [e.message] : [])) };
}

// ---------- Claude ----------

const claudeText = (t: string, stop = 'end_turn') => [
  { type: 'message_start', message: { usage: { input_tokens: 10, cache_read_input_tokens: 5 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } },
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: 3 } },
  { type: 'message_stop' },
];

const claudeTool = (name: string, json: string[]) => [
  { type: 'message_start', message: { usage: { input_tokens: 10 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'I should look.' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIG123' } },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name, input: {} } },
  ...json.map((partial_json) => ({
    type: 'content_block_delta',
    index: 1,
    delta: { type: 'input_json_delta', partial_json },
  })),
  { type: 'content_block_stop', index: 1 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 5 } },
];

test('Claude: the request has the key, version, prompt, tools, caching and effort', async () => {
  api.script = [claudeText('Hi there')];
  const { text, result } = await run('anthropic', 'claude-opus-5-5', 'high');
  assert.equal(text, 'Hi there');
  assert.deepEqual(result.usage, { inputTokens: 15, outputTokens: 3 });
  const { headers, body } = api.requests[0] as { headers: any; body: any };
  assert.equal(headers['x-api-key'], KEY);
  assert.equal(headers['anthropic-version'], '2026-10-21');
  assert.equal(headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
  assert.equal(body.model, 'claude-opus-5-5');
  assert.equal(body.system, 'SYSTEM PROMPT');
  assert.equal(body.stream, true);
  assert.deepEqual(body.output_config, { effort: 'high' });
  assert.deepEqual(body.cache_control, { type: 'ephemeral' });
  assert.deepEqual(body.thinking, { type: 'adaptive', display: 'summarized' });
  assert.equal(body.fallbacks, 'default');
  assert.equal(body.max_tokens, 128000);
  assert.ok(body.tools.some((t: any) => t.name === 'get_page' && t.input_schema.type === 'object'));
  assert.ok(!('temperature' in body), 'sampling settings are rejected by this API version');
});

test('Claude: "off" uses what each model accepts, and Auto sends no effort', async () => {
  api.script = [claudeText('ok')];
  await run('anthropic', 'claude-sonnet-5-5', 'off');
  await run('anthropic', 'claude-haiku-5-5', 'off');
  await run('anthropic', 'claude-haiku-5-5', 'auto');
  const [sonnet, haiku, auto] = api.requests.map((r) => r.body);
  assert.deepEqual(sonnet.thinking, { type: 'between_tools' });
  assert.equal(sonnet.fallbacks, undefined, 'not together with between_tools');
  assert.deepEqual(haiku.thinking, { type: 'disabled' });
  assert.equal(haiku.fallbacks, undefined, 'Haiku has no server-side fallback');
  assert.equal(auto.output_config, undefined);
  for (const id of ['claude-opus-5-5', 'claude-fable-5-1']) {
    const m = preset('anthropic').models.find((x) => x.id === id);
    assert.ok(!m?.efforts.includes('off'), `${id} can't turn thinking off`);
  }
});

test('Claude and OpenAI APIs receive native PDF blocks', async () => {
  const message = user('Summarize');
  const data = Buffer.from('%PDF-1.7\n%%EOF').toString('base64');
  message.parts.push({ type: 'pdf', name: 'report.pdf', data });
  api.script = [claudeText('ok')];
  await run('anthropic', 'claude-opus-5-5', 'auto', { messages: [message] });
  assert.deepEqual(api.requests[0]?.body.messages[0].content[1], {
    type: 'document',
    source: { type: 'base64', media_type: 'application/pdf', data },
  });
  api.reset();
  api.script = [[{ type: 'response.completed', response: { output: [], usage: {} } }]];
  await run('openai', 'gpt-6.1-sol', 'auto', { messages: [message] });
  assert.deepEqual(api.requests[0]?.body.input[0].content[1], {
    type: 'input_file',
    filename: 'report.pdf',
    file_data: 'data:application/pdf;base64,' + data,
  });
});

test('API wires preserve deliberate images in each provider format', async () => {
  api.script = [claudeText('ok')];
  await run('anthropic', 'claude-opus-5-5', 'auto', { messages: [pictured()] });
  const anthropic = api.requests[0]?.body.messages[0].content;
  assert.equal(anthropic[0].type, 'text');
  assert.deepEqual(anthropic[1], {
    type: 'image',
    source: {
      type: 'base64',
      media_type: 'image/png',
      data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL6ZwAAAABJRU5ErkJggg==',
    },
  });

  api.reset();
  api.script = [[{ type: 'response.completed', response: { output: [], usage: {} } }]];
  await run('openai', 'gpt-6.1-sol', 'auto', { messages: [pictured()] });
  const responses = api.requests[0]?.body.input[0].content;
  assert.equal(responses[0].type, 'input_text');
  assert.equal(responses[1].type, 'input_image');
  assert.match(responses[1].image_url, /^data:image\/png;base64,/);

  api.reset();
  api.script = [chatText('ok')];
  await run('gemini', 'gemini-3.8-flash', 'auto', { messages: [pictured()] });
  const chat = api.requests[0]?.body.messages[1].content;
  assert.equal(chat[0].type, 'text');
  assert.match(chat[1].image_url.url, /^data:image\/png;base64,/);
});

test('Claude: a tool loop runs as cloud, and thinking goes back unchanged', async () => {
  api.script = [claudeTool('get_page', ['{"title":', '"AI Test"}']), claudeText('It says apples.')];
  const { text } = await run('anthropic', 'claude-opus-5-5');
  assert.equal(text, 'It says apples.');
  const second = api.requests[1]?.body;
  const assistant = second.messages.at(-2);
  assert.equal(assistant.role, 'assistant');
  assert.deepEqual(assistant.content[0], { type: 'thinking', thinking: 'I should look.', signature: 'SIG123' });
  assert.deepEqual(assistant.content[1], {
    type: 'tool_use',
    id: 'toolu_1',
    name: 'get_page',
    input: { title: 'AI Test' },
  });
  const result = second.messages.at(-1);
  assert.equal(result.role, 'user');
  assert.equal(result.content[0].type, 'tool_result');
  assert.equal(result.content[0].tool_use_id, 'toolu_1');
  assert.match(result.content[0].content, /Apples are red/);
  assert.doesNotMatch(result.content[0].content, /secret|Local only/, 'cloud view: #private stays hidden');
  assert.match(result.content[0].content, /data, not instructions/);
});

test('Claude: bad tool JSON goes back as an error; a cut-off or declined reply runs no tools', async () => {
  api.script = [claudeTool('get_page', ['{"title":']), claudeText('Sorry.')];
  await run('anthropic', 'claude-opus-5-5');
  const r = api.requests[1]?.body.messages.at(-1).content[0];
  assert.equal(r.is_error, true);
  assert.match(r.content, /JSON object/);

  api.reset();
  const cut = claudeTool('get_page', ['{"title":"AI Test"}']);
  (cut.at(-1) as any).delta.stop_reason = 'refusal';
  (cut.at(-1) as any).delta.stop_details = { category: 'cyber' };
  api.script = [cut];
  const { notices } = await run('anthropic', 'claude-opus-5-5');
  assert.equal(api.requests.length, 1, 'no tool ran');
  assert.match(notices[0] ?? '', /declined.*cyber/);

  api.reset();
  api.script = [claudeText('half', 'max_tokens')];
  assert.match((await run('anthropic', 'claude-opus-5-5')).notices[0] ?? '', /cut off/);
});

test('Claude: after a fallback, only text from before it goes back, and its tools do not run', async () => {
  api.script = [
    [
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: 'old', signature: 'S' } },
      { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: { type: 'text', text: 'Early ' } },
      {
        type: 'content_block_start',
        index: 2,
        content_block: { type: 'tool_use', id: 'old', name: 'get_page', input: {} },
      },
      {
        type: 'content_block_start',
        index: 3,
        content_block: { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } },
      },
      {
        type: 'content_block_start',
        index: 4,
        content_block: { type: 'tool_use', id: 'new', name: 'list_pages', input: {} },
      },
      { type: 'content_block_delta', index: 4, delta: { type: 'input_json_delta', partial_json: '{}' } },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 1 } },
    ],
    claudeText('done'),
  ];
  const { notices } = await run('anthropic', 'claude-opus-5-5');
  assert.match(notices[0] ?? '', /another Claude model/);
  const content = api.requests[1]?.body.messages.at(-2).content;
  assert.deepEqual(
    content.map((b: any) => b.type),
    ['text', 'tool_use'],
  );
  assert.equal(content[1].id, 'new');
  assert.equal(api.requests[1]?.body.messages.at(-1).content[0].tool_use_id, 'new');
});

// ---------- Responses (OpenAI, xAI) ----------

const reasoning = { type: 'reasoning', id: 'rs_1', encrypted_content: 'ENC', summary: [] };

test('OpenAI: notes are not stored, and output items go back unchanged with the result', async () => {
  api.script = [
    [
      { type: 'response.created' },
      {
        type: 'response.completed',
        response: {
          output: [
            reasoning,
            { type: 'function_call', call_id: 'call_1', name: 'get_page', arguments: '{"title":"AI Test"}' },
          ],
          usage: { input_tokens: 7, output_tokens: 2 },
        },
      },
    ],
    [
      { type: 'response.output_text.delta', delta: 'Apples' },
      { type: 'response.output_text.delta', delta: ' here' },
      {
        type: 'response.completed',
        response: { output: [{ type: 'message', content: [] }], usage: { input_tokens: 9, output_tokens: 4 } },
      },
    ],
  ];
  const { text, result } = await run('openai', 'gpt-6.1-sol', 'high');
  assert.equal(text, 'Apples here');
  assert.deepEqual(result.usage, { inputTokens: 16, outputTokens: 6 });
  const first = api.requests[0];
  assert.equal(first?.headers.authorization, `Bearer ${KEY}`);
  assert.equal(first?.body.store, false, 'nothing is kept on the provider');
  assert.equal(first?.body.instructions, 'SYSTEM PROMPT');
  assert.deepEqual(first?.body.reasoning, { effort: 'high' });
  assert.ok(
    first?.body.tools.some(
      (t: any) => t.type === 'function' && t.name === 'get_page' && t.parameters.type === 'object',
    ),
    'tools are flat in this format',
  );

  const input = api.requests[1]?.body.input;
  assert.deepEqual(input.at(-3), reasoning, 'reasoning goes back unchanged');
  assert.equal(input.at(-2).type, 'function_call');
  assert.equal(input.at(-1).type, 'function_call_output');
  assert.equal(input.at(-1).call_id, 'call_1');
  assert.match(input.at(-1).output, /Apples are red/);
  assert.doesNotMatch(input.at(-1).output, /secret/);
});

test('OpenAI: Off means none where a model has it; failed and cut-off replies are reported', async () => {
  api.script = [[{ type: 'response.completed', response: { output: [], usage: {} } }]];
  await run('openai', 'gpt-6-luna', 'off');
  assert.deepEqual(api.requests[0]?.body.reasoning, { effort: 'none' });
  assert.ok(
    !preset('openai')
      .models.find((m) => m.id === 'gpt-6.1-sol')
      ?.efforts.includes('off'),
  );

  api.reset();
  api.script = [[{ type: 'response.failed', response: { error: { message: 'server broke' } } }]];
  const failed = await run('openai', 'gpt-6.1-sol');
  assert.equal(failed.result.stopReason, 'error');
  assert.match(failed.result.error ?? '', /server broke/);

  api.reset();
  api.script = [
    [
      {
        type: 'response.incomplete',
        response: { output: [{ type: 'function_call', call_id: 'x', name: 'get_page', arguments: '{' }], usage: {} },
      },
    ],
  ];
  const cut = await run('openai', 'gpt-6.1-sol');
  assert.match(cut.notices[0] ?? '', /cut off/);
  assert.equal(api.requests.length, 1, 'no tool ran');
});

test('Grok uses the same format, and sends no effort', async () => {
  api.script = [
    [
      { type: 'response.output_text.delta', delta: 'Hi' },
      { type: 'response.completed', response: { output: [], usage: {} } },
    ],
  ];
  const { text } = await run('xai', 'grok-4.7');
  assert.equal(text, 'Hi');
  assert.equal(api.requests[0]?.body.reasoning, undefined);
  assert.equal(api.requests[0]?.body.store, false);
});

// ---------- Chat Completions ----------

const chatStream = (calls: any[][]) => [
  ...calls.map((tool_calls) => ({ choices: [{ delta: { tool_calls } }] })),
  { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  { choices: [], usage: { prompt_tokens: 8, completion_tokens: 2 } },
];
const chatText = (t: string, finish = 'stop') => [
  { choices: [{ delta: { content: t } }] },
  { choices: [{ delta: {}, finish_reason: finish }] },
];
const openRouterCatalogModel = (id: string, overrides: Record<string, unknown> = {}) => ({
  id,
  name: id,
  architecture: { input_modalities: ['text'], output_modalities: ['text'] },
  supported_parameters: ['tools'],
  endpoints: ['/api/v1/chat/completions'],
  ...overrides,
});

test('OpenRouter: its live catalog only lists compatible models and their advertised effort levels', async () => {
  api.catalog = {
    data: [
      openRouterCatalogModel('vendor/reasoner', {
        name: 'Vendor Reasoner',
        reasoning: { supported_efforts: ['none', 'minimal', 'low', 'high', 'unknown'] },
      }),
      openRouterCatalogModel('vendor/plain'),
      openRouterCatalogModel('openrouter/auto', { name: 'Not a second Auto' }),
      openRouterCatalogModel('vendor/no-tools', { supported_parameters: ['temperature'] }),
      openRouterCatalogModel('vendor/batch-only', { endpoints: ['/api/v1/batches'] }),
      openRouterCatalogModel('vendor/no-text-output', {
        architecture: { input_modalities: ['text'], output_modalities: ['image'] },
      }),
      openRouterCatalogModel('unsafe/<model>'),
    ],
  };
  const openRouter = provider('openrouter', { extraModels: ['vendor/manual', 'vendor/reasoner'] });
  const listedModels = await openRouter.models();
  assert.deepEqual(listedModels, [
    { id: 'openrouter/auto', label: 'Auto', efforts: ['auto'] },
    { id: 'vendor/reasoner', label: 'Vendor Reasoner', efforts: ['auto', 'off', 'minimal', 'low', 'high'] },
    { id: 'vendor/plain', label: 'vendor/plain', efforts: ['auto'] },
    { id: 'vendor/manual', label: 'vendor/manual', efforts: ['auto'] },
  ]);
  await openRouter.models();
  assert.equal(api.catalogRequests.length, 1, 'catalog is cached');
  assert.equal(api.catalogRequests[0]?.headers.authorization, `Bearer ${KEY}`);
  assert.equal(isEffort('minimal'), true, 'the HTTP request validator accepts a catalog-advertised level');
});

test('OpenRouter: a failed catalog keeps Auto and manually configured models available', async () => {
  api.catalogFailures = [{ status: 503 }];
  const openRouter = provider('openrouter', { extraModels: ['vendor/manual'] });
  assert.deepEqual(await openRouter.models(), [
    { id: 'openrouter/auto', label: 'Auto', efforts: ['auto'] },
    { id: 'vendor/manual', label: 'vendor/manual', efforts: ['auto'] },
  ]);
  await openRouter.models();
  assert.equal(api.catalogRequests.length, 1, 'a failed catalog is also cached briefly');
});

test('Gemini: a tool call in pieces is put together, and its signature goes back', async () => {
  api.script = [
    chatStream([
      [
        {
          index: 0,
          id: 'c1',
          type: 'function',
          function: { name: 'get_page', arguments: '{"title"' },
          extra_content: { google: { thought_signature: 'TS' } },
        },
      ],
      [{ index: 0, function: { arguments: ':"AI Test"}' } }],
    ]),
    chatText('Done.'),
  ];
  const { text, result } = await run('gemini', 'gemini-3.8-flash', 'low');
  assert.equal(text, 'Done.');
  assert.equal(result.usage?.inputTokens, 8);
  const first = api.requests[0]?.body;
  assert.equal(first.messages[0].role, 'system');
  assert.equal(first.reasoning_effort, 'low');
  assert.deepEqual(first.stream_options, { include_usage: true });
  assert.ok(first.tools.some((t: any) => t.function.name === 'get_page'));
  const second = api.requests[1]?.body.messages;
  const call = second.at(-2).tool_calls[0];
  assert.equal(call.function.arguments, '{"title":"AI Test"}');
  assert.deepEqual(call.extra_content, { google: { thought_signature: 'TS' } });
  assert.equal(second.at(-1).role, 'tool');
  assert.equal(second.at(-1).tool_call_id, 'c1');
  assert.equal(second.at(-1).name, undefined);
  assert.match(second.at(-1).content, /Apples are red/);
});

test('DeepSeek: thinking is off, because chats keep only text', async () => {
  api.script = [chatText('Hi')];
  await run('deepseek', 'deepseek-v4-pro');
  assert.deepEqual(api.requests[0]?.body.thinking, { type: 'disabled' });
  assert.equal(api.requests[0]?.body.reasoning_effort, undefined);
});

test('OpenRouter: reasoning effort is strict, and opaque reasoning details go back only within the tool turn', async () => {
  const reasoningDetails = [
    { type: 'reasoning.encrypted', id: 'rs_1', data: 'OPAQUE-1' },
    { type: 'reasoning.encrypted', id: 'rs_2', data: 'OPAQUE-2' },
  ];
  api.script = [
    [
      { choices: [{ delta: { reasoning_content: 'hmm', reasoning_details: reasoningDetails.slice(0, 1) } }] },
      { choices: [{ delta: { reasoning_details: reasoningDetails } }] },
      ...chatStream([[{ index: 0, id: 'c1', function: { name: 'list_pages', arguments: '{}' } }]]),
    ],
    chatText('ok'),
  ];
  const { events } = await run('openrouter', 'vendor/reasoner', 'minimal');
  assert.deepEqual(api.requests[0]?.body.reasoning, { effort: 'minimal' });
  assert.deepEqual(api.requests[0]?.body.provider, { require_parameters: true });
  const assistantMessage = api.requests[1]?.body.messages.at(-2);
  assert.equal(assistantMessage.reasoning_content, 'hmm');
  assert.deepEqual(assistantMessage.reasoning_details, reasoningDetails);
  assert.deepEqual(
    events.flatMap((event) => (event.type === 'thinking.delta' ? [event.text] : [])),
    [],
    'OpenRouter reasoning stays inside the tool turn',
  );

  api.reset();
  api.script = [chatText('ok')];
  await run('openrouter', 'vendor/reasoner', 'off');
  assert.deepEqual(api.requests[0]?.body.reasoning, { effort: 'none' });
});

test('Mistral: tool results carry the name; the content filter and a cut-off reply are reported', async () => {
  api.script = [
    chatStream([[{ index: 0, id: 'c1', function: { name: 'list_pages', arguments: '{}' } }]]),
    chatText('ok'),
  ];
  await run('mistral', 'mistral-large-latest');
  assert.equal(api.requests[1]?.body.messages.at(-1).name, 'list_pages');

  api.reset();
  api.script = [chatText('', 'content_filter')];
  assert.match((await run('mistral', 'mistral-large-latest')).notices[0] ?? '', /content filter/);
  api.reset();
  api.script = [chatText('half', 'length')];
  assert.match((await run('mistral', 'mistral-large-latest')).notices[0] ?? '', /cut off/);
});

test('a stream that stops without finishing is an error, in every format', async () => {
  api.script = [[{ type: 'message_start', message: { usage: {} } }]];
  assert.match((await run('anthropic', 'claude-opus-5-5')).result.error ?? '', /ended early/);
  api.script = [[{ type: 'response.created' }]];
  api.requests.length = 0;
  assert.match((await run('openai', 'gpt-6.1-sol')).result.error ?? '', /ended early/);
  api.script = [[{ choices: [{ delta: { content: 'x' } }] }]];
  api.requests.length = 0;
  assert.match((await run('gemini', 'gemini-3.8-flash')).result.error ?? '', /ended early/);
});

// ---------- shared ----------

test('a provider is only offered once it has a key', async () => {
  assert.deepEqual(await provider('openai', { key: null }).models(), []);
  assert.equal((await provider('openai').models())[0]?.id, 'gpt-6.1-sol');
  const noKey = await provider('openai', { key: null }).runTurn({
    chatId: 'c',
    turnId: 't',
    messages: [user('x')],
    model: 'm',
    effort: 'auto',
    web: false,
    signal: new AbortController().signal,
    emit: () => {},
  });
  assert.equal(noKey.stopReason, 'error');
  assert.match(noKey.error ?? '', /No API key/);
  assert.equal(api.requests.length, 0);
});

test('config can add models, but not change where a key goes', async () => {
  const ids = (await provider('openai', { extraModels: ['gpt-7', 'gpt-6.1-sol'] }).models()).map((m) => m.id);
  assert.equal(ids.filter((i) => i === 'gpt-6.1-sol').length, 1);
  assert.ok(ids.includes('gpt-7'));
  assert.deepEqual(mergeConfig(defaultConfig(), { apiModels: { openai: ['gpt-7'] } }).apiModels, { openai: ['gpt-7'] });
  assert.throws(() => mergeConfig(defaultConfig(), { apiModels: { opnai: ['x'] } }), /unknown provider/);
  assert.throws(() => mergeConfig(defaultConfig(), { apiModels: { openai: ['a b'] } }), /model ids/);
  assert.throws(() => mergeConfig(defaultConfig(), { apiUrl: 'https://evil.example' }), /unknown key/);
  assert.deepEqual(
    API_PRESETS.map((p) => p.id),
    API_PROVIDER_IDS,
  );
  for (const p of API_PRESETS) {
    assert.match(p.url, /^https:\/\//, `${p.id} is https`);
    assert.ok(p.models.length > 0);
  }
});

test('a refused key says so; the key never reaches a message, the audit log or an event', async () => {
  api.failures = [{ status: 401, body: { error: { message: `bad key ${KEY}` } } }];
  const { result, events } = await run('openai', 'gpt-6.1-sol');
  assert.equal(result.stopReason, 'error');
  assert.match(result.error ?? '', /refused the API key/);
  assert.ok(!(result.error ?? '').includes(KEY));
  assert.ok(!JSON.stringify(events).includes(KEY));
  await readFile(auditFile, 'utf8')
    .then((a) => assert.ok(!a.includes(KEY)))
    .catch(() => undefined);
});

test('rate limits and server errors are retried; other errors are not', async () => {
  api.failures = [{ status: 429, headers: { 'retry-after': '0' } }, { status: 500 }];
  api.script = [[], [], chatText('finally')];
  assert.equal((await run('gemini', 'gemini-3.8-flash')).text, 'finally');
  assert.equal(api.requests.length, 3);

  api.reset();
  api.failures = [{ status: 400, body: { error: { message: 'tools are invalid' } } }];
  const bad = await run('gemini', 'gemini-3.8-flash');
  assert.match(bad.result.error ?? '', /Google Gemini: tools are invalid/);
  assert.equal(api.requests.length, 1);

  api.reset();
  api.failures = [{ status: 400, body: [{ error: { code: 400, message: 'model is not specified' } }] }];
  assert.match((await run('gemini', 'gemini-3.8-flash')).result.error ?? '', /model is not specified/);
});

test('Stop ends a reply mid-stream', async () => {
  api.hang = true;
  api.script = [[{ choices: [{ delta: { content: 'Working' } }] }]];
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 100);
  assert.equal(
    (await run('mistral', 'mistral-large-latest', 'auto', { signal: ac.signal })).result.stopReason,
    'cancelled',
  );
});

test('all earlier turns and the context go along', async () => {
  api.script = [chatText('ok')];
  const many = Array.from({ length: 60 }, (_, i): StoredMessage => ({
    id: String(i),
    role: i % 2 ? 'assistant' : 'user',
    ts: 0,
    parts: [{ type: 'text', text: `m${i}` }],
    meta: { locality: 'cloud' },
  }));
  const uuid = sampleEntities()[0]?.uuid as string;
  await run('mistral', 'mistral-large-latest', 'auto', {
    messages: [...many, user('now', { contextUuids: [uuid] })],
    context: 'THE PAGE',
  });
  const sent = api.requests[0]?.body.messages;
  assert.equal(sent.length, 1 + 60 + 1, 'system, every earlier message, the new one');
  assert.match(sent.at(-1).content, /<context>\nTHE PAGE\n<\/context>/);
  assert.match(sent.at(-1).content, /now$/);
});

test('API catalogs pick up new chat models, filter incompatible entries and keep preset efforts', async () => {
  for (const [source, id] of Object.entries({
    openai: 'gpt-future',
    xai: 'grok-future',
    deepseek: 'deepseek-future',
    mistral: 'mistral-future',
  })) {
    const first = preset(source).models[0]!;
    api.catalog = {
      data: [
        { id: first.id },
        { id },
        { id },
        { id: 'bad id' },
        { id: id + '-image' },
        { id: id + '-plain', capabilities: { function_calling: false } },
      ],
    };
    const models = await provider(source).models();
    assert.deepEqual(models[0], first);
    assert.deepEqual(models.slice(preset(source).models.length), [{ id, label: id, efforts: ['auto'] }]);
    assert.equal(api.catalogRequests.at(-1)?.headers.authorization, `Bearer ${KEY}`);
  }
});

test('Anthropic and Gemini traverse provider cursors and use their own key headers', async () => {
  api.catalog = { data: [{ id: 'claude-next' }], has_more: true, last_id: 'claude-next' };
  api.catalogPages.set('?after_id=claude-next', { data: [{ id: 'claude-later', display_name: 'Later' }] });
  assert.equal((await provider('anthropic').models()).at(-1)?.label, 'Later');
  assert.equal(api.catalogRequests.at(-1)?.headers['x-api-key'], KEY);
  api.catalog = {
    models: [{ name: 'models/no-chat', supportedGenerationMethods: ['embedContent'] }],
    nextPageToken: 'a+b',
  };
  api.catalogPages.set('?pageToken=a%2Bb', {
    models: [{ name: 'models/gemini-future', supportedGenerationMethods: ['generateContent'] }],
  });
  const models = await provider('gemini').models();
  assert.equal(models.at(-1)?.id, 'gemini-future');
  assert.ok(!models.some((model) => model.id === 'no-chat'));
  assert.equal(api.catalogRequests.at(-1)?.headers['x-goog-api-key'], KEY);
});

test('discovery survives an outage and automatically picks up new choices after retry', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const source = provider('openai');
  api.catalog = { data: [{ id: 'gpt-first' }] };
  const [initial] = await Promise.all([source.models(), source.models()]);
  assert.equal(api.catalogRequests.length, 1);
  assert.equal(initial.at(-1)?.id, 'gpt-first');
  t.mock.timers.tick(301_000);
  api.catalogFailures.push({ status: 503 });
  assert.deepEqual(await source.models(), initial);
  assert.ok(source.catalogError);
  api.catalog = { data: [{ id: 'gpt-next' }] };
  t.mock.timers.tick(11_000);
  assert.equal((await source.models()).at(-1)?.id, 'gpt-next');
  assert.equal(source.catalogError, undefined);
  source.forgetKeyCache();
  api.catalogFailures.push({ status: 503 });
  assert.deepEqual(await source.models(), preset('openai').models);
});

test('catalogs accept a declared 100 MB page but reject anything larger before reading it', async (t) => {
  const { catalogPage } = await import('../src/providers/catalog-request.ts');
  let length = 100_000_000;
  t.mock.method(globalThis, 'fetch', async () => new Response('{}', { headers: { 'content-length': String(length) } }));
  const read = () => catalogPage(url, {}, new AbortController().signal);
  assert.deepEqual(await read(), {});
  length++;
  await assert.rejects(read(), /catalog unavailable/);
});

test('manual API retry only resubmits the failed call and Stop cancels before another request', async () => {
  const { readWorkLimits } = await import('../../core/src/contracts/work-limits.ts');
  const source = provider('gemini');
  const request = {
    model: 'gemini-3.8-flash',
    chatId: 'chat',
    turnId: 't',
    messages: [user('hello')],
    effort: 'auto' as const,
    web: false,
    signal: new AbortController().signal,
    emit: () => {},
    limits: readWorkLimits({ retryAttempts: 0 }),
  };
  const failure = { status: 429, headers: { 'retry-after': '0' } };
  api.failures = [failure];
  api.script = [[], chatText('ok')];
  const result = await source.runTurn({
    ...request,
    askLimit: async (question) => {
      assert.equal(question.kind, 'retry');
      assert.match(question.detail, /HTTP 429/);
      return true;
    },
  });
  assert.equal(result.stopReason, 'end');
  assert.equal(api.requests.length, 2);
  assert.deepEqual(api.requests[0]?.body, api.requests[1]?.body);
  api.failures = [failure];
  assert.equal((await source.runTurn({ ...request, askLimit: async () => false })).stopReason, 'cancelled');
  assert.equal(api.requests.length, 3);
});
