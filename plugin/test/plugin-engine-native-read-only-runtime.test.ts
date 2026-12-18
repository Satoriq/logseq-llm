import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PROPERTIES_QUERY } from '../../core/src/graph/graph-query.ts';
import { createPluginEngineUserInstructionsStore } from '../src/engine/instructions-store/index.ts';
import type {
  PluginOllamaChatRequest,
  PluginOllamaCompletion,
  PluginOllamaToolRoundCompletion,
  PluginOllamaToolRoundRequest,
} from '../src/engine/ollama/index.ts';
import { createPluginEngineNativeReadOnlyRuntime } from '../src/engine/native-read-only-runtime/index.ts';
import { PLUGIN_ENGINE_NATIVE_READ_ONLY_BASE_SYSTEM_PROMPT } from '../src/engine/native-system-prompt.ts';
import { createPluginPrivacySnapshotStore } from '../src/engine/privacy-store/index.ts';
import { createPluginEngineRuleOverrideStore } from '../src/engine/rules-store/index.ts';
import { SDK_DB_SCHEMA_QUERY, SDK_LEGACY_SCHEMA_QUERY } from '../src/engine/sdk-graph/index.ts';
import type { SdkDatabase } from '../src/engine/sdk-graph/index.ts';
import type { FileStorageLike, WebLockManagerLike } from '../src/engine/storage/index.ts';
import type { ApprovalRequest, ApprovalResponse, ApprovalView } from '../../core/src/contracts/approval.ts';

const TURN_ID = '00000000-0000-4000-8000-0000000000d1';

class FakeStorage implements FileStorageLike {
  readonly values = new Map<string, unknown>();

  async getItem(key: string): Promise<unknown> {
    return this.values.get(key);
  }

  async setItem(key: string, value: string): Promise<void> {
    this.values.set(key, value);
  }

  async removeItem(key: string): Promise<void> {
    this.values.delete(key);
  }

  async hasItem(key: string): Promise<boolean> {
    return this.values.has(key);
  }

  async allKeys(): Promise<string[]> {
    return [...this.values.keys()];
  }
}

class FakeLocks implements WebLockManagerLike {
  readonly names: string[] = [];

  async request<T>(name: string, _options: { mode: 'exclusive' }, operation: () => Promise<T>): Promise<T> {
    this.names.push(name);
    return operation();
  }
}

class FakeDatabase implements SdkDatabase {
  readonly calls: string[] = [];

  async datascriptQuery<T = unknown>(query: string, ..._inputs: unknown[]): Promise<T> {
    this.calls.push(query);
    if (query === SDK_DB_SCHEMA_QUERY) return [[1]] as T;
    if (query === SDK_LEGACY_SCHEMA_QUERY) return [] as T;
    if (query === PROPERTIES_QUERY) return [] as T;
    if (query.includes('(clojure.string/includes? ?name ?text)')) return [[1]] as T;
    if (query.includes(':in $ [?e ...]')) {
      return [
        [{ id: 1, uuid: '00000000-0000-4000-8000-0000000000a1', title: 'Salary plan', name: 'salary plan' }],
      ] as T;
    }
    return [] as T;
  }
}

class FakeOllama {
  readonly textRequests: PluginOllamaChatRequest[] = [];
  readonly toolRequests: PluginOllamaToolRoundRequest[] = [];

  async complete(request: PluginOllamaChatRequest): Promise<PluginOllamaCompletion> {
    this.textRequests.push(request);
    throw new Error('the native read-only runtime must retain its tool loop');
  }

  async completeToolRound(request: PluginOllamaToolRoundRequest): Promise<PluginOllamaToolRoundCompletion> {
    this.toolRequests.push(request);
    return { text: 'A local answer.', toolCalls: [] };
  }
}

class ReviewingOllama extends FakeOllama {
  async completeToolRound(request: PluginOllamaToolRoundRequest): Promise<PluginOllamaToolRoundCompletion> {
    this.toolRequests.push(request);
    if (this.toolRequests.length === 1) {
      return { text: '', toolCalls: [{ function: { name: 'search_pages', arguments: { query: 'plan' } } }] };
    }
    return { text: 'The reviewed result was used.', toolCalls: [] };
  }
}

function reviewResponse(
  request: ApprovalRequest,
  chatId: string,
  turnId: string,
  decision: ApprovalResponse['decision'],
): ApprovalResponse {
  const view: ApprovalView = {
    ...request,
    id: '00000000-0000-4000-8000-0000000000f1',
    chatId,
    turnId,
    createdAt: 1,
  };
  return { view, decision };
}

function options(
  storage = new FakeStorage(),
  db = new FakeDatabase(),
  locks = new FakeLocks(),
  ollama = new FakeOllama(),
) {
  let activeGraph: string | null = 'Demo';
  return {
    storage,
    db,
    locks,
    ollama,
    options: {
      db,
      graph: 'Demo',
      activeGraph: async () => activeGraph,
      storage,
      locks: { locks },
      ollama,
      baseSystemPrompt: 'Use only reviewed, privacy-filtered note data.',
      review: {},
      events: () => ({ append: () => undefined }),
      identity: { randomUUID: () => TURN_ID },
    },
    setActiveGraph: (next: string | null) => {
      activeGraph = next;
    },
  };
}

test('the native runtime factory refuses a missing explicit privacy snapshot before it probes the graph or model', async () => {
  const fixture = options();

  await assert.rejects(
    () => createPluginEngineNativeReadOnlyRuntime(fixture.options),
    /explicit saved privacy snapshot/,
  );

  assert.deepEqual(fixture.db.calls, []);
  assert.equal(fixture.ollama.toolRequests.length, 0);
  assert.equal(fixture.storage.values.size, 0);
});

test('a native-runtime readiness preflight creates no chat, audit, or model state', async () => {
  const fixture = options();
  await createPluginPrivacySnapshotStore(fixture.storage, { locks: fixture.locks }).save({
    graph: 'Demo',
    staticRules: { deny: [], allow: [] },
    pills: { local: [], cloud: [], none: [] },
    bannedWords: [],
  });

  const runtime = await createPluginEngineNativeReadOnlyRuntime({
    ...fixture.options,
    baseSystemPrompt: PLUGIN_ENGINE_NATIVE_READ_ONLY_BASE_SYSTEM_PROMPT,
  });

  assert.match(PLUGIN_ENGINE_NATIVE_READ_ONLY_BASE_SYSTEM_PROMPT, /Plugin beta/);
  assert.deepEqual(await runtime.chats.list(), []);
  assert.deepEqual(await runtime.audit.list(), []);
  assert.equal(fixture.ollama.textRequests.length, 0);
  assert.equal(fixture.ollama.toolRequests.length, 0);
  assert.equal(
    [...fixture.storage.values.keys()].some(
      (key) => key.includes('/graphs/') && (key.includes('/chats/') || key.includes('/audit/')),
    ),
    false,
  );
});

test('the selected native factory offers append_blocks only with an injected editor and card port', async () => {
  const fixture = options();
  await createPluginPrivacySnapshotStore(fixture.storage, { locks: fixture.locks }).save({
    graph: 'Demo',
    staticRules: { deny: [], allow: [] },
    pills: { local: [], cloud: [], none: [] },
    bannedWords: [],
  });
  const runtime = await createPluginEngineNativeReadOnlyRuntime({
    ...fixture.options,
    appendWrite: {
      editor: {
        insertBatchBlock: async () => [],
      },
      updateEditor: {
        updateBlock: async () => undefined,
      },
      pageEditor: {
        createPage: async () => undefined,
        deletePage: async () => undefined,
        renamePage: async () => undefined,
      },
      blockEditor: {
        removeBlock: async () => undefined,
        moveBlock: async () => undefined,
      },
      metadataEditor: {
        upsertBlockProperty: async () => undefined,
        removeBlockProperty: async () => undefined,
        addBlockTag: async () => undefined,
        removeBlockTag: async () => undefined,
        createTag: async () => '00000000-0000-4000-8000-000000000099',
      },
      approvals: {
        request: async (chatId, turnId, request) =>
          reviewResponse(request, chatId, turnId, { decision: 'reject', reason: 'user' }),
        resolved: () => undefined,
        progress: () => undefined,
        endTurn: () => undefined,
      },
    },
  });

  assert.equal(
    runtime.toolDefinitions.some((tool) => tool.name === 'append_blocks' && tool.kind === 'write'),
    true,
  );
  assert.equal(
    runtime.toolDefinitions.some((tool) => tool.name === 'update_block' && tool.kind === 'write'),
    true,
  );
  for (const name of ['create_page', 'rename_page', 'remove_pages']) {
    assert.equal(
      runtime.toolDefinitions.some((tool) => tool.name === name && tool.kind === 'write'),
      true,
      name,
    );
  }
  for (const name of ['remove_blocks', 'move_blocks']) {
    assert.equal(
      runtime.toolDefinitions.some((tool) => tool.name === name && tool.kind === 'write'),
      true,
      name,
    );
  }
  assert.equal(
    runtime.toolDefinitions.some((tool) => tool.name === 'update_tags_and_properties' && tool.kind === 'write'),
    true,
    'one tool for tags and properties on many blocks and pages',
  );
  for (const name of ['set_block_property', 'remove_block_property', 'add_block_tag', 'remove_block_tag']) {
    assert.equal(
      runtime.toolDefinitions.some((tool) => tool.name === name),
      false,
      `${name} is replaced`,
    );
  }
  // The normal native DB runtime reuses the Bridge's browser-safe graph
  // reads and navigation definitions rather than exposing only beta reads.
  for (const name of [
    'search_blocks',
    'get_block',
    'get_backlinks',
    'list_tasks',
    'list_pages',
    'list_tags',
    'search_tags',
    'search_properties',
    'list_nodes',
    'list_properties',
    'find_by_property',
    'open_page',
    'open_block',
  ]) {
    assert.equal(
      runtime.toolDefinitions.some((tool) => tool.name === name),
      true,
      name,
    );
  }
  assert.equal(
    (await runtime.toolRunner.toolsFor('local')).some((tool) => tool.name === 'append_blocks'),
    true,
  );
  assert.equal(
    (await runtime.toolRunner.toolsFor('local')).some((tool) => tool.name === 'open_page'),
    true,
  );
  assert.equal(
    (await runtime.toolRunner.toolsFor('local', 'worker')).some((tool) => tool.name === 'append_blocks'),
    false,
  );
  assert.equal(
    (await runtime.toolRunner.toolsFor('local', 'worker')).some((tool) => tool.name === 'create_page'),
    false,
  );
  assert.equal(
    (await runtime.toolRunner.toolsFor('local', 'worker')).some((tool) => tool.name === 'open_page'),
    false,
  );
});

test('the native runtime factory joins production-owned state and SDK adapters without an app route', async () => {
  const fixture = options();
  await createPluginPrivacySnapshotStore(fixture.storage, { locks: fixture.locks }).save({
    graph: 'Demo',
    staticRules: { deny: [], allow: [] },
    pills: { local: ['#private'], cloud: [], none: [] },
    bannedWords: [],
  });
  await createPluginEngineUserInstructionsStore(fixture.storage, { locks: fixture.locks }).save('Answer briefly.');
  await createPluginEngineRuleOverrideStore(fixture.storage, { locks: fixture.locks }).save(
    'Use the imported custom rules.',
  );

  const runtime = await createPluginEngineNativeReadOnlyRuntime(fixture.options);
  assert.deepEqual(runtime.readiness, { graph: 'Demo', properties: 0, schema: 'db', supported: true });
  assert.equal(fixture.db.calls.includes(SDK_DB_SCHEMA_QUERY), true);
  assert.equal(fixture.db.calls.includes(PROPERTIES_QUERY), true);

  const chat = await runtime.chats.create('Native beta');
  const result = await runtime.turnRunner.run({
    chatId: chat.id,
    text: 'Hello.',
    model: 'local:latest',
    contextTokens: 8192,
    signal: new AbortController().signal,
  });

  assert.equal(result.assistant.text, 'A local answer.');
  assert.equal(fixture.ollama.textRequests.length, 0);
  assert.equal(fixture.ollama.toolRequests.length, 1);
  const systemPrompt = fixture.ollama.toolRequests[0]?.messages[0]?.content ?? '';
  assert.match(systemPrompt, /^Use the imported custom rules\./);
  assert.match(systemPrompt, /<user_instructions>\nAnswer briefly\.\n<\/user_instructions>/);
  assert.doesNotMatch(systemPrompt, /Use only reviewed, privacy-filtered note data\./);
  assert.equal((await runtime.rules.read())?.text, 'Use the imported custom rules.');
  assert.deepEqual(
    (await runtime.audit.list()).map((record) => [record.kind, record.chatId]),
    [
      ['turn.start', chat.id],
      ['turn.end', chat.id],
    ],
  );

  await runtime.removeChat(chat.id);
  assert.equal(await runtime.chats.read(chat.id), null);
  assert.deepEqual(await runtime.audit.list(), []);
});

test('the native runtime factory does not reuse a legacy privacy snapshot from another graph', async () => {
  const fixture = options();
  await createPluginPrivacySnapshotStore(fixture.storage, { locks: fixture.locks }).save({
    graph: 'Other graph',
    staticRules: { deny: [], allow: [] },
    pills: { local: [], cloud: [], none: [] },
    bannedWords: [],
  });

  await assert.rejects(
    () => createPluginEngineNativeReadOnlyRuntime(fixture.options),
    /explicit saved privacy snapshot/,
  );
  assert.deepEqual(fixture.db.calls, []);
  assert.equal(fixture.ollama.toolRequests.length, 0);
});

test('the native runtime factory keeps journals inside the active graph scope', async () => {
  const fixture = options();
  const privacy = createPluginPrivacySnapshotStore(fixture.storage, { locks: fixture.locks });
  await privacy.save({
    graph: 'Demo',
    staticRules: { deny: [], allow: [] },
    pills: { local: [], cloud: [], none: [] },
    bannedWords: [],
  });
  const demoRuntime = await createPluginEngineNativeReadOnlyRuntime(fixture.options);
  const demoChat = await demoRuntime.chats.create('Demo only');
  await demoRuntime.audit.record({ kind: 'tool', chatId: demoChat.id, tool: 'search_pages' });

  fixture.setActiveGraph('Other graph');
  await privacy.save({
    graph: 'Other graph',
    staticRules: { deny: [], allow: [] },
    pills: { local: [], cloud: [], none: [] },
    bannedWords: [],
  });
  const otherRuntime = await createPluginEngineNativeReadOnlyRuntime({ ...fixture.options, graph: 'Other graph' });

  assert.deepEqual(await otherRuntime.chats.list(), []);
  assert.deepEqual(await otherRuntime.audit.list(), []);
  assert.deepEqual(
    (await demoRuntime.chats.list()).map((chat) => chat.id),
    [demoChat.id],
  );
  assert.deepEqual(
    (await demoRuntime.audit.list()).map((record) => record.chatId),
    [demoChat.id],
  );
  const otherChat = await otherRuntime.chats.create('Other only');
  assert.notEqual(otherChat.id, demoChat.id);
  const journalKeys = [...fixture.storage.values.keys()].filter((key) => key.includes('/chats/'));
  assert.equal(journalKeys.length, 2);
  assert.equal(
    journalKeys.some((key) => key.includes('Demo') || key.includes('Other graph')),
    false,
  );
  assert.equal(fixture.ollama.toolRequests.length, 0);
});

test('the native runtime factory refuses a changed active graph before it probes the DB', async () => {
  const fixture = options();
  await createPluginPrivacySnapshotStore(fixture.storage, { locks: fixture.locks }).save({
    graph: 'Demo',
    staticRules: { deny: [], allow: [] },
    pills: { local: [], cloud: [], none: [] },
    bannedWords: [],
  });
  fixture.setActiveGraph('Other graph');

  await assert.rejects(() => createPluginEngineNativeReadOnlyRuntime(fixture.options), /after Logseq changes graphs/);
  assert.deepEqual(fixture.db.calls, []);
  assert.equal(fixture.ollama.toolRequests.length, 0);
});

test('a constructed native runtime rechecks graph and privacy before a future local turn', async () => {
  const fixture = options();
  const privacy = createPluginPrivacySnapshotStore(fixture.storage, { locks: fixture.locks });
  await privacy.save({
    graph: 'Demo',
    staticRules: { deny: [], allow: [] },
    pills: { local: [], cloud: [], none: [] },
    bannedWords: [],
  });
  const runtime = await createPluginEngineNativeReadOnlyRuntime(fixture.options);
  const chat = await runtime.chats.create('Native beta');

  fixture.setActiveGraph('Other graph');
  await assert.rejects(
    () =>
      runtime.turnRunner.run({
        chatId: chat.id,
        text: 'Do not send.',
        model: 'local:latest',
        contextTokens: 8192,
        signal: new AbortController().signal,
      }),
    /after Logseq changes graphs/,
  );
  assert.deepEqual((await runtime.chats.read(chat.id))?.messages, []);
  assert.equal(fixture.ollama.toolRequests.length, 0);

  fixture.setActiveGraph('Demo');
  await runtime.privacy.save({
    graph: 'Demo',
    staticRules: { deny: [], allow: [] },
    pills: { local: [], cloud: [], none: [] },
    bannedWords: ['changed safeguard'],
  });
  await assert.rejects(
    () =>
      runtime.turnRunner.run({
        chatId: chat.id,
        text: 'Still do not send.',
        model: 'local:latest',
        contextTokens: 8192,
        signal: new AbortController().signal,
      }),
    /after its privacy policy changes/,
  );
  assert.deepEqual((await runtime.chats.read(chat.id))?.messages, []);
  assert.equal(fixture.ollama.toolRequests.length, 0);
});

test('the native factory binds content review and consent receipts to the imported banned-word snapshot', async () => {
  const fixture = options();
  await createPluginPrivacySnapshotStore(fixture.storage, { locks: fixture.locks }).save({
    graph: 'Demo',
    staticRules: { deny: [], allow: [] },
    pills: { local: [], cloud: [], none: [] },
    bannedWords: ['salary'],
  });
  const runtime = await createPluginEngineNativeReadOnlyRuntime(fixture.options);
  const chat = await runtime.chats.create('Native beta');

  const result = await runtime.toolRunner.call(
    'search_pages',
    { query: 'plan' },
    {
      locality: 'local',
      chatId: chat.id,
      turnId: TURN_ID,
    },
  );

  assert.equal(result.isError, false);
  assert.match(result.text, /\[removed\]/);
  assert.doesNotMatch(result.text, /Salary plan/);
  assert.deepEqual(
    (await runtime.audit.list()).map((record) => [record.kind, record.tool, record.outcome]),
    [['tool', 'search_pages', undefined]],
  );
});

test('the native runtime sends banned graph text to a local model only after an explicit accept, and substitutes denied text', async () => {
  for (const [name, decision, expected] of [
    ['accept', { decision: 'apply', accepted: ['0'], reason: 'user' }, true],
    ['deny', { decision: 'reject', reason: 'user' }, false],
  ] as const) {
    const ollama = new ReviewingOllama();
    const fixture = options(new FakeStorage(), new FakeDatabase(), new FakeLocks(), ollama);
    await createPluginPrivacySnapshotStore(fixture.storage, { locks: fixture.locks }).save({
      graph: 'Demo',
      staticRules: { deny: [], allow: [] },
      pills: { local: [], cloud: [], none: [] },
      bannedWords: ['salary'],
    });
    const requests: ApprovalRequest[] = [];
    const runtime = await createPluginEngineNativeReadOnlyRuntime({
      ...fixture.options,
      review: {
        request: async (chatId, turnId, request) => {
          requests.push(request);
          return reviewResponse(request, chatId, turnId, decision);
        },
      },
    });
    const chat = await runtime.chats.create('Native beta');
    await runtime.turnRunner.run({
      chatId: chat.id,
      turnId: TURN_ID,
      text: 'Find my plan.',
      model: 'local:latest',
      contextTokens: 8192,
      signal: new AbortController().signal,
    });

    assert.equal(requests.length, 1, name);
    const toolText = ollama.toolRequests[1]?.messages.find((message) => message.role === 'tool')?.content ?? '';
    assert.equal(toolText.includes('Salary plan'), expected, name);
    if (!expected) assert.match(toolText, /\[removed\]/, name);
  }
});

test('an aborted native review cancels before the reviewed result can make a second model call', async () => {
  const ollama = new ReviewingOllama();
  const fixture = options(new FakeStorage(), new FakeDatabase(), new FakeLocks(), ollama);
  await createPluginPrivacySnapshotStore(fixture.storage, { locks: fixture.locks }).save({
    graph: 'Demo',
    staticRules: { deny: [], allow: [] },
    pills: { local: [], cloud: [], none: [] },
    bannedWords: ['salary'],
  });
  const controller = new AbortController();
  let notices = 0;
  const runtime = await createPluginEngineNativeReadOnlyRuntime({
    ...fixture.options,
    review: {
      request: async (chatId, turnId, request) =>
        reviewResponse(request, chatId, turnId, { decision: 'reject', reason: 'aborted' }),
      cancel: () => controller.abort(),
      notice: () => {
        notices += 1;
      },
    },
  });
  const chat = await runtime.chats.create('Native beta');
  await assert.rejects(
    () =>
      runtime.turnRunner.run({
        chatId: chat.id,
        turnId: TURN_ID,
        text: 'Find my plan.',
        model: 'local:latest',
        contextTokens: 8192,
        signal: controller.signal,
      }),
    /aborted/,
  );

  assert.equal(ollama.toolRequests.length, 1);
  assert.equal(notices, 1);
});
