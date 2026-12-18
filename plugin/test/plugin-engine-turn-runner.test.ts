import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AuditEntry } from '../../core/src/contracts/audit.ts';
import type { ExclusiveLock } from '../../core/src/contracts/storage-port.ts';
import type { EngineChat, EngineChatMessage, EngineChatRole } from '../src/engine/chat-store/index.ts';
import type { PluginOllamaChatRequest, PluginOllamaCompletion } from '../src/engine/ollama/index.ts';
import type {
  PluginEngineToolLoopInput,
  PluginEngineToolLoopPort,
  PluginEngineToolLoopResult,
} from '../src/engine/tool-loop/index.ts';
import {
  PLUGIN_ENGINE_TURN_LOCK_PREFIX,
  PluginEngineTurnRunner,
  pluginEnginePromptCharacterBudget,
} from '../src/engine/turn-runner/index.ts';
import type { PluginEngineTurnEvent } from '../src/engine/turn-runner/index.ts';

const CHAT_ID = '00000000-0000-4000-8000-0000000000a1';

class FakeLock implements ExclusiveLock {
  readonly names: string[] = [];

  async runExclusive<T>(name: string, operation: () => Promise<T>): Promise<T> {
    this.names.push(name);
    return operation();
  }
}

class FakeChats {
  readonly chat: EngineChat = {
    meta: { version: 1, id: CHAT_ID, title: 'Engine beta', createdAt: 1, updatedAt: 1, messageCount: 0 },
    messages: [],
  };
  readonly appendCalls: Array<{ role: EngineChatRole; text: string }> = [];

  async read(id: string): Promise<EngineChat | null> {
    if (id !== CHAT_ID) return null;
    return {
      meta: { ...this.chat.meta, messageCount: this.chat.messages.length },
      messages: this.chat.messages.map((message) => ({ ...message })),
    };
  }

  async append(id: string, role: EngineChatRole, text: string): Promise<EngineChatMessage> {
    if (id !== CHAT_ID) throw new Error('unexpected chat');
    this.appendCalls.push({ role, text });
    const message: EngineChatMessage = {
      version: 1,
      id: `00000000-0000-4000-8000-${String(this.chat.messages.length + 1).padStart(12, '0')}`,
      sequence: this.chat.messages.length + 1,
      role,
      text,
      createdAt: this.chat.messages.length + 2,
    };
    this.chat.messages.push(message);
    return { ...message };
  }
}

class FakeOllama {
  readonly requests: PluginOllamaChatRequest[] = [];
  completion: PluginOllamaCompletion = {
    text: 'Answer.',
    thinking: 'Private thought.',
    usage: { inputTokens: 12, outputTokens: 7 },
  };
  failure: Error | null = null;

  async complete(request: PluginOllamaChatRequest): Promise<PluginOllamaCompletion> {
    this.requests.push(request);
    if (this.failure) throw this.failure;
    return this.completion;
  }
}

class FakeToolLoop implements PluginEngineToolLoopPort {
  readonly requests: PluginEngineToolLoopInput[] = [];
  completion: PluginEngineToolLoopResult = {
    completion: {
      text: 'Tool answer.',
      thinking: 'Checked the tool.',
      usage: { inputTokens: 18, outputTokens: 9 },
      toolCalls: [],
    },
    rounds: 2,
    calls: 1,
  };

  async run(input: PluginEngineToolLoopInput): Promise<PluginEngineToolLoopResult> {
    this.requests.push(input);
    return this.completion;
  }
}

function runner(
  options: {
    failure?: Error;
    toolLoop?: PluginEngineToolLoopPort;
    audit?: boolean;
    beforeRun?: () => Promise<void>;
  } = {},
) {
  const chats = new FakeChats();
  const ollama = new FakeOllama();
  ollama.failure = options.failure ?? null;
  const lock = new FakeLock();
  const events: PluginEngineTurnEvent[] = [];
  const audit: AuditEntry[] = [];
  const turns = new PluginEngineTurnRunner({
    chats,
    ollama,
    lock,
    systemPrompt: 'Stay local and answer plainly.',
    ...(options.toolLoop === undefined ? {} : { toolLoop: options.toolLoop }),
    ...(options.beforeRun === undefined ? {} : { beforeRun: options.beforeRun }),
    ...(options.audit === true ? { audit: { record: async (entry: AuditEntry) => audit.push(entry) } } : {}),
    identity: { randomUUID: () => 'turn-call-1' },
    emit: (event) => events.push(event),
  });
  return { chats, ollama, lock, events, audit, turns };
}

test('a dormant plugin-engine turn persists one local exchange and emits buffered lifecycle events', async () => {
  const { chats, ollama, lock, events, turns } = runner();
  const controller = new AbortController();
  const result = await turns.run({
    chatId: CHAT_ID,
    text: 'Hello.',
    model: 'local:latest',
    contextTokens: 8192,
    effort: 'off',
    signal: controller.signal,
  });

  assert.deepEqual(chats.appendCalls, [
    { role: 'user', text: 'Hello.' },
    { role: 'assistant', text: 'Answer.' },
  ]);
  assert.equal(result.assistant.text, 'Answer.');
  assert.deepEqual(ollama.requests, [
    {
      model: 'local:latest',
      messages: [
        { role: 'system', content: 'Stay local and answer plainly.' },
        { role: 'user', content: 'Hello.' },
      ],
      contextTokens: 8192,
      effort: 'off',
      signal: controller.signal,
    },
  ]);
  assert.deepEqual(lock.names, [PLUGIN_ENGINE_TURN_LOCK_PREFIX + CHAT_ID]);
  assert.deepEqual(events, [
    {
      type: 'model.start',
      callId: 'turn-call-1',
      operation: 'chat',
      provider: 'ollama',
      model: 'local:latest',
      contextWindowTokens: 8192,
    },
    { type: 'model.first_token', callId: 'turn-call-1' },
    { type: 'thinking.delta', text: 'Private thought.' },
    { type: 'text.delta', text: 'Answer.' },
    {
      type: 'model.end',
      callId: 'turn-call-1',
      ok: true,
      usage: { inputTokens: 12, outputTokens: 7 },
      contextTokens: 12,
      contextWindowTokens: 8192,
    },
  ]);
});

test('an explicitly injected dormant tool loop owns the tool rounds while the turn runner persists only its final answer', async () => {
  const toolLoop = new FakeToolLoop();
  const { chats, ollama, events, turns } = runner({ toolLoop });
  const controller = new AbortController();

  const result = await turns.run({
    chatId: CHAT_ID,
    text: 'Read the page.',
    model: 'local:latest',
    contextTokens: 8192,
    effort: 'low',
    signal: controller.signal,
  });

  assert.equal(ollama.requests.length, 0, 'the text-only transport remains unused when the explicit loop is supplied');
  assert.deepEqual(toolLoop.requests, [
    {
      chatId: CHAT_ID,
      turnId: 'turn-call-1',
      locality: 'local',
      model: 'local:latest',
      messages: [
        { role: 'system', content: 'Stay local and answer plainly.' },
        { role: 'user', content: 'Read the page.' },
      ],
      contextTokens: 8192,
      effort: 'low',
      signal: controller.signal,
    },
  ]);
  assert.deepEqual(chats.appendCalls, [
    { role: 'user', text: 'Read the page.' },
    { role: 'assistant', text: 'Tool answer.' },
  ]);
  assert.equal(result.completion.text, 'Tool answer.');
  assert.deepEqual(events, [
    {
      type: 'model.start',
      callId: 'turn-call-1',
      operation: 'chat',
      provider: 'ollama',
      model: 'local:latest',
      contextWindowTokens: 8192,
    },
    { type: 'model.first_token', callId: 'turn-call-1' },
    { type: 'thinking.delta', text: 'Checked the tool.' },
    { type: 'text.delta', text: 'Tool answer.' },
    {
      type: 'model.end',
      callId: 'turn-call-1',
      ok: true,
      usage: { inputTokens: 18, outputTokens: 9 },
      contextTokens: 18,
      contextWindowTokens: 8192,
    },
  ]);
});

test('a selected host route can keep its visible turn id through the tool loop and audit boundary', async () => {
  const toolLoop = new FakeToolLoop();
  const { audit, events, turns } = runner({ toolLoop, audit: true });
  const turnId = 'panel-turn-42';

  await turns.run({
    chatId: CHAT_ID,
    turnId,
    text: 'Use the selected panel id.',
    model: 'local:latest',
    contextTokens: 8192,
    signal: new AbortController().signal,
  });

  assert.equal(toolLoop.requests[0]?.turnId, turnId);
  assert.equal((events[0] as { callId?: string } | undefined)?.callId, turnId);
  assert.deepEqual(
    audit.map((entry) => entry.turnId),
    [turnId, turnId],
  );
});

test('a fully composed local turn records content-free start and end receipts around the model call', async () => {
  const { audit, turns } = runner({ audit: true });

  await turns.run({
    chatId: CHAT_ID,
    text: 'Audit this turn.',
    model: 'local:latest',
    contextTokens: 8192,
    signal: new AbortController().signal,
  });

  assert.deepEqual(audit, [
    {
      kind: 'turn.start',
      chatId: CHAT_ID,
      turnId: 'turn-call-1',
      provider: 'ollama',
      model: 'local:latest',
      locality: 'local',
      sentUuids: [],
    },
    {
      kind: 'turn.end',
      chatId: CHAT_ID,
      turnId: 'turn-call-1',
      provider: 'ollama',
      model: 'local:latest',
      locality: 'local',
      outcome: 'completed',
    },
  ]);
});

test('a failed local completion persists only the user message and reports a safe lifecycle failure', async () => {
  const { chats, ollama, events, turns } = runner({
    failure: new Error('network detail must not enter lifecycle events'),
  });
  await assert.rejects(
    () =>
      turns.run({
        chatId: CHAT_ID,
        text: 'Try again.',
        model: 'local:latest',
        contextTokens: 8192,
        signal: new AbortController().signal,
      }),
    /network detail/,
  );
  assert.equal(ollama.requests.length, 1);
  assert.deepEqual(chats.appendCalls, [{ role: 'user', text: 'Try again.' }]);
  assert.deepEqual(events, [
    {
      type: 'model.start',
      callId: 'turn-call-1',
      operation: 'chat',
      provider: 'ollama',
      model: 'local:latest',
      contextWindowTokens: 8192,
    },
    { type: 'model.end', callId: 'turn-call-1', ok: false, error: 'model call failed', contextWindowTokens: 8192 },
  ]);
});

test('a dormant local turn bounds only the prompt and preserves the full durable journal', async () => {
  const { chats, ollama, turns } = runner();
  await chats.append(CHAT_ID, 'user', 'old user '.repeat(700));
  await chats.append(CHAT_ID, 'assistant', 'old assistant '.repeat(700));
  await chats.append(CHAT_ID, 'user', 'recent user '.repeat(400));
  await chats.append(CHAT_ID, 'assistant', 'recent assistant '.repeat(400));
  chats.appendCalls.length = 0;

  const contextTokens = 8192;
  assert.equal(pluginEnginePromptCharacterBudget(contextTokens), 12_288);
  await turns.run({
    chatId: CHAT_ID,
    text: 'Current question.',
    model: 'local:latest',
    contextTokens,
    signal: new AbortController().signal,
  });

  assert.deepEqual(ollama.requests[0]?.messages, [
    { role: 'system', content: 'Stay local and answer plainly.' },
    { role: 'user', content: 'recent user '.repeat(400) },
    { role: 'assistant', content: 'recent assistant '.repeat(400) },
    { role: 'user', content: 'Current question.' },
  ]);
  assert.deepEqual(
    chats.chat.messages.map((message) => message.text),
    [
      'old user '.repeat(700),
      'old assistant '.repeat(700),
      'recent user '.repeat(400),
      'recent assistant '.repeat(400),
      'Current question.',
      'Answer.',
    ],
  );
});

test('a dormant plugin-engine turn rejects malformed input before it touches storage or a model', async () => {
  const { chats, ollama, lock, events, turns } = runner();
  await assert.rejects(
    () =>
      turns.run({
        chatId: CHAT_ID,
        text: '  ',
        model: 'local:latest',
        contextTokens: 8192,
        signal: new AbortController().signal,
      }),
    /turn text/,
  );
  await assert.rejects(
    () =>
      turns.run({
        chatId: CHAT_ID,
        text: 'hello',
        model: 'gemma4:cloud',
        contextTokens: 8192,
        signal: new AbortController().signal,
      }),
    /local Ollama model/,
  );
  await assert.rejects(
    () =>
      turns.run({
        chatId: CHAT_ID,
        text: 'hello',
        model: 'local:latest',
        contextTokens: 4096,
        signal: new AbortController().signal,
      }),
    /reply reserve/,
  );
  await assert.rejects(
    () =>
      turns.run({
        chatId: CHAT_ID,
        text: 'x'.repeat(12_288),
        model: 'local:latest',
        contextTokens: 8192,
        signal: new AbortController().signal,
      }),
    /exceeds the selected context/,
  );
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(
    () =>
      turns.run({
        chatId: CHAT_ID,
        text: 'hello',
        model: 'local:latest',
        contextTokens: 8192,
        signal: cancelled.signal,
      }),
    (error: unknown) => error instanceof Error && error.name === 'AbortError',
  );
  assert.equal(chats.appendCalls.length, 0);
  assert.equal(ollama.requests.length, 0);
  assert.equal(lock.names.length, 0);
  assert.equal(events.length, 0);
});

test('a host-backed preflight rejects before it locks or persists a user turn', async () => {
  const { chats, ollama, lock, events, turns } = runner({
    beforeRun: async () => {
      throw new Error('native graph moved');
    },
  });

  await assert.rejects(
    () =>
      turns.run({
        chatId: CHAT_ID,
        text: 'Do not persist this.',
        model: 'local:latest',
        contextTokens: 8192,
        signal: new AbortController().signal,
      }),
    /native graph moved/,
  );
  assert.equal(chats.appendCalls.length, 0);
  assert.equal(ollama.requests.length, 0);
  assert.equal(lock.names.length, 0);
  assert.equal(events.length, 0);
});
