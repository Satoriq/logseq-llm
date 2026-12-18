import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PLUGIN_ENGINE_DROPPED_TOOL_RESULT,
  PluginEngineToolLoop,
  boundPluginEngineToolRoundTranscript,
} from '../src/engine/tool-loop/index.ts';
import type {
  PluginOllamaToolRoundCompletion,
  PluginOllamaToolRoundMessage,
  PluginOllamaToolRoundRequest,
} from '../src/engine/ollama/index.ts';
import type { ToolCaller, ToolDef, ToolResult, ToolTurnMode } from '../src/engine/tool-runner/index.ts';

const CHAT_ID = '00000000-0000-4000-8000-0000000000b1';
const TURN_ID = '00000000-0000-4000-8000-0000000000b2';

class FakeOllama {
  readonly requests: PluginOllamaToolRoundRequest[] = [];
  readonly completions: PluginOllamaToolRoundCompletion[];

  constructor(completions: PluginOllamaToolRoundCompletion[]) {
    this.completions = [...completions];
  }

  async completeToolRound(request: PluginOllamaToolRoundRequest): Promise<PluginOllamaToolRoundCompletion> {
    this.requests.push(request);
    const completion = this.completions.shift();
    if (!completion) throw new Error('unexpected model call');
    return completion;
  }
}

class FakeTools {
  readonly offered: ToolDef[];
  readonly toolsForCalls: Array<{ locality: string; mode: ToolTurnMode | undefined }> = [];
  readonly calls: Array<{ name: string; raw: unknown; caller: ToolCaller }> = [];
  result: ToolResult = { text: '<notes>Page "Roadmap"\n- transport boundary</notes>', isError: false };

  constructor(offered: ToolDef[] = [getPageTool()]) {
    this.offered = offered;
  }

  async toolsFor(locality: 'cloud' | 'local', mode?: ToolTurnMode): Promise<ToolDef[]> {
    this.toolsForCalls.push({ locality, mode });
    return this.offered;
  }

  async call(name: string, raw: unknown, caller: ToolCaller): Promise<ToolResult> {
    this.calls.push({ name, raw, caller });
    return this.result;
  }
}

function getPageTool(): ToolDef {
  return {
    name: 'get_page',
    description: 'Read a visible page.',
    inputSchema: {
      type: 'object',
      properties: { title: { type: 'string' } },
      required: ['title'],
      additionalProperties: false,
    },
    kind: 'read',
    label: () => 'reading a page',
    async run() {
      return { text: '', sentUuids: [], hiddenCount: 0 };
    },
  };
}

function writeTool(): ToolDef {
  return {
    name: 'create_page',
    description: 'Create a page.',
    inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'] },
    kind: 'write',
    label: () => 'creating a page',
    async run() {
      return { text: '', sentUuids: [], hiddenCount: 0 };
    },
  };
}

function input(signal = new AbortController().signal) {
  return {
    chatId: CHAT_ID,
    turnId: TURN_ID,
    locality: 'local' as const,
    model: 'local:latest',
    messages: [
      { role: 'system' as const, content: 'Stay local.' },
      { role: 'user' as const, content: 'What starts the roadmap?' },
    ],
    contextTokens: 8192,
    signal,
  };
}

test('a dormant tool loop composes injected schemas, reviewed results, and bounded local model rounds', async () => {
  const ollama = new FakeOllama([
    {
      text: 'I will check the page.',
      thinking: 'Need the page.',
      usage: { inputTokens: 11, outputTokens: 4 },
      toolCalls: [{ function: { name: 'get_page', arguments: { title: 'Roadmap' } } }],
    },
    {
      text: 'The roadmap starts with the transport boundary.',
      usage: { inputTokens: 17, outputTokens: 8 },
      toolCalls: [],
    },
  ]);
  const tools = new FakeTools();
  const loop = new PluginEngineToolLoop({ ollama, tools });
  const controller = new AbortController();

  const result = await loop.run(input(controller.signal));

  assert.deepEqual(result, {
    completion: {
      text: 'I will check the page.\n\nThe roadmap starts with the transport boundary.',
      thinking: 'Need the page.',
      usage: { inputTokens: 28, outputTokens: 12 },
      toolCalls: [],
    },
    rounds: 2,
    calls: 1,
  });
  assert.deepEqual(tools.toolsForCalls, [{ locality: 'local', mode: undefined }]);
  assert.deepEqual(tools.calls, [
    {
      name: 'get_page',
      raw: { title: 'Roadmap' },
      caller: { locality: 'local', chatId: CHAT_ID, turnId: TURN_ID, signal: controller.signal },
    },
  ]);
  assert.deepEqual(ollama.requests, [
    {
      model: 'local:latest',
      messages: [
        { role: 'system', content: 'Stay local.' },
        { role: 'user', content: 'What starts the roadmap?' },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'get_page',
            description: 'Read a visible page.',
            parameters: {
              type: 'object',
              properties: { title: { type: 'string' } },
              required: ['title'],
              additionalProperties: false,
            },
          },
        },
      ],
      contextTokens: 8192,
      signal: controller.signal,
    },
    {
      model: 'local:latest',
      messages: [
        { role: 'system', content: 'Stay local.' },
        { role: 'user', content: 'What starts the roadmap?' },
        {
          role: 'assistant',
          content: 'I will check the page.',
          thinking: 'Need the page.',
          toolCalls: [{ function: { name: 'get_page', arguments: { title: 'Roadmap' } } }],
        },
        { role: 'tool', toolName: 'get_page', content: '<notes>Page "Roadmap"\n- transport boundary</notes>' },
      ],
      tools: [
        {
          type: 'function',
          function: {
            name: 'get_page',
            description: 'Read a visible page.',
            parameters: {
              type: 'object',
              properties: { title: { type: 'string' } },
              required: ['title'],
              additionalProperties: false,
            },
          },
        },
      ],
      contextTokens: 8192,
      signal: controller.signal,
    },
  ]);
});

test('the bounded tool transcript drops old history and old tool results before the newest result', () => {
  const messages: PluginOllamaToolRoundMessage[] = [
    { role: 'system', content: 'S' },
    { role: 'user', content: 'old user '.repeat(30) },
    { role: 'assistant', content: 'old assistant '.repeat(30) },
    { role: 'user', content: 'now' },
    { role: 'assistant', content: '', toolCalls: [{ function: { name: 'get_page', arguments: {} } }] },
    { role: 'tool', toolName: 'get_page', content: 'a'.repeat(120) },
    { role: 'tool', toolName: 'get_page', content: 'b'.repeat(50) },
  ];

  const retainedStart = boundPluginEngineToolRoundTranscript(messages, 3, 4163);

  assert.equal(retainedStart, 1);
  assert.deepEqual(
    messages.map((message) => message.role),
    ['system', 'user', 'assistant', 'tool', 'tool'],
  );
  assert.equal(messages[1]?.content, 'now');
  assert.equal(messages[3]?.content, PLUGIN_ENGINE_DROPPED_TOOL_RESULT);
  assert.equal(messages[4]?.content, 'b'.repeat(50));
});

test('the loop refuses an unavailable tool set or a call beyond its round cap before executing it', async () => {
  const noToolsOllama = new FakeOllama([]);
  await assert.rejects(
    new PluginEngineToolLoop({ ollama: noToolsOllama, tools: new FakeTools([]) }).run(input()),
    /at least one offered tool/,
  );
  assert.equal(noToolsOllama.requests.length, 0);

  const cappedOllama = new FakeOllama([{ text: '', toolCalls: [{ function: { name: 'get_page', arguments: {} } }] }]);
  const cappedTools = new FakeTools();
  await assert.rejects(
    new PluginEngineToolLoop({ ollama: cappedOllama, tools: cappedTools, maxRounds: 1 }).run(input()),
    /1-round limit/,
  );
  assert.equal(cappedTools.calls.length, 0);
});

test('the beta loop keeps writes out unless its caller explicitly enables reviewed writes', async () => {
  const ollama = new FakeOllama([{ text: 'No tool needed.', toolCalls: [] }]);
  const tools = new FakeTools([getPageTool(), writeTool()]);

  await new PluginEngineToolLoop({ ollama, tools }).run(input());

  assert.deepEqual(
    ollama.requests[0]?.tools.map((tool) => tool.function.name),
    ['get_page'],
  );
  assert.equal(tools.calls.length, 0);

  const inventedWrite = new FakeOllama([
    { text: '', toolCalls: [{ function: { name: 'create_page', arguments: { title: 'No' } } }] },
  ]);
  await assert.rejects(new PluginEngineToolLoop({ ollama: inventedWrite, tools }).run(input()), /not offered/);
  assert.equal(tools.calls.length, 0);

  const enabled = new FakeOllama([
    { text: '', toolCalls: [{ function: { name: 'create_page', arguments: { title: 'Approved' } } }] },
    { text: 'Created after review.', toolCalls: [] },
  ]);
  const enabledTools = new FakeTools([getPageTool(), writeTool()]);
  await new PluginEngineToolLoop({ ollama: enabled, tools: enabledTools, allowWrites: true }).run(input());
  assert.deepEqual(
    enabled.requests[0]?.tools.map((tool) => tool.function.name),
    ['get_page', 'create_page'],
  );
  assert.deepEqual(
    enabledTools.calls.map((call) => call.name),
    ['create_page'],
  );
});

test('a host-backed tool-loop preflight rejects before tools or a local model run', async () => {
  const ollama = new FakeOllama([]);
  const tools = new FakeTools();
  const loop = new PluginEngineToolLoop({
    ollama,
    tools,
    beforeRun: async () => {
      throw new Error('native graph moved');
    },
  });

  await assert.rejects(() => loop.run(input()), /native graph moved/);
  assert.deepEqual(tools.toolsForCalls, []);
  assert.deepEqual(tools.calls, []);
  assert.deepEqual(ollama.requests, []);
});
