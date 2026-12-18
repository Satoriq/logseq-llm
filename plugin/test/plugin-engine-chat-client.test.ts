import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BridgeEvent } from '../src/contracts/plugin-contracts.ts';
import { PluginEngineChatClient, PLUGIN_ENGINE_CHAT_PROVIDER } from '../src/app/plugin-engine-chat-client.ts';
import type { PluginEngineNativeReadOnlyRuntime } from '../src/engine/native-read-only-runtime/index.ts';
import type { ToolEventSink } from '../src/engine/tool-runner/index.ts';
import type { ApprovalRequest, ApprovalResponse, ApprovalView } from '../../core/src/contracts/approval.ts';
import type { ContentReviewOptions } from '../src/engine/content-review/index.ts';

const CHAT_ID = '00000000-0000-4000-8000-0000000000c1';
const TURN_ID = '00000000-0000-4000-8000-0000000000d1';
const APPROVAL_ID = '00000000-0000-4000-8000-0000000000f1';

function runtime(events: (chatId: string) => ToolEventSink): PluginEngineNativeReadOnlyRuntime {
  const messages: Array<{ id: string; sequence: number; role: 'user' | 'assistant'; text: string; createdAt: number }> =
    [];
  let exists = false;
  return {
    chats: {
      create: async (title: string) => {
        exists = true;
        return { version: 1, id: CHAT_ID, title, createdAt: 1, updatedAt: 1, messageCount: 0 };
      },
      list: async () =>
        exists
          ? [
              {
                version: 1,
                id: CHAT_ID,
                title: 'Native beta',
                createdAt: 1,
                updatedAt: messages.length + 1,
                messageCount: messages.length,
              },
            ]
          : [],
      read: async (id: string) =>
        id !== CHAT_ID || !exists
          ? null
          : {
              meta: {
                version: 1,
                id: CHAT_ID,
                title: 'Native beta',
                createdAt: 1,
                updatedAt: messages.length + 1,
                messageCount: messages.length,
              },
              messages: messages.map((message) => ({ version: 1, ...message })),
            },
    },
    turnRunner: {
      run: async (input: { chatId: string; turnId?: string; text: string }) => {
        messages.push({
          id: '00000000-0000-4000-8000-0000000000e1',
          sequence: 1,
          role: 'user',
          text: input.text,
          createdAt: 2,
        });
        events(input.chatId).append(
          'tool.start',
          { callId: 'read-1', name: 'search_pages', label: 'searching pages' },
          input.turnId,
        );
        events(input.chatId).append('tool.end', { callId: 'read-1', ok: true, summary: '1 item(s)' }, input.turnId);
        const assistant = {
          version: 1 as const,
          id: '00000000-0000-4000-8000-0000000000e2',
          sequence: 2,
          role: 'assistant' as const,
          text: 'Local answer.',
          createdAt: 3,
        };
        messages.push(assistant);
        return {
          assistant,
          completion: {
            text: assistant.text,
            thinking: 'Checked locally.',
            usage: { inputTokens: 9, outputTokens: 2 },
          },
        };
      },
    },
    removeChat: async (id: string) => {
      if (id === CHAT_ID) exists = false;
    },
  } as unknown as PluginEngineNativeReadOnlyRuntime;
}

async function settled(): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

type NativeReviewHooks = Pick<ContentReviewOptions, 'request' | 'resolved' | 'cancel' | 'notice'>;

function reviewRequest(): ApprovalRequest {
  return {
    tool: 'banned_words',
    title: 'Review 1 block with banned words',
    target: 'the result of search_pages',
    body: { kind: 'banned', items: [{ id: '0', text: 'Salary plan', matches: ['salary'] }] },
    warnings: ['Deny keeps a block from the model.'],
    alwaysAsk: true,
  };
}

function reviewRuntime(review: NativeReviewHooks, decisions: ApprovalResponse[]): PluginEngineNativeReadOnlyRuntime {
  let exists = false;
  return {
    chats: {
      create: async (title: string) => {
        exists = true;
        return { version: 1, id: CHAT_ID, title, createdAt: 1, updatedAt: 1, messageCount: 0 };
      },
      list: async () => [],
      read: async () =>
        exists
          ? {
              meta: { version: 1, id: CHAT_ID, title: 'Native beta', createdAt: 1, updatedAt: 1, messageCount: 0 },
              messages: [],
            }
          : null,
    },
    turnRunner: {
      run: async (input: { chatId: string; turnId: string }) => {
        const response = await review.request?.(input.chatId, input.turnId, reviewRequest());
        if (!response) throw new Error('test runtime needs native review hooks');
        decisions.push(response);
        const outcome =
          response.decision.reason === 'aborted'
            ? 'aborted'
            : response.decision.decision === 'apply'
              ? 'applied'
              : 'rejected';
        review.resolved?.(response.view, outcome, outcome === 'applied' ? '1 accepted, 0 denied' : 'nothing sent');
        if (outcome === 'aborted') {
          review.cancel?.(input.chatId);
          review.notice?.(
            input.chatId,
            input.turnId,
            'You stopped this question at a banned-words card. Nothing more was sent to the model.',
          );
          throw Object.assign(new Error('stopped'), { name: 'AbortError' });
        }
        return {
          assistant: {
            version: 1 as const,
            id: '00000000-0000-4000-8000-0000000000e2',
            sequence: 2,
            role: 'assistant' as const,
            text: outcome,
            createdAt: 3,
          },
          completion: { text: outcome },
        };
      },
    },
    removeChat: async () => {
      exists = false;
    },
  } as unknown as PluginEngineNativeReadOnlyRuntime;
}

test('native Qwen engine controls expose status and restart without creating a chat runtime', async () => {
  let restarts = 0;
  const client = new PluginEngineChatClient({
    createRuntime: async (events) => runtime(events),
    models: async () => [],
    nativeQwen: {
      status: () => 'ready',
      prepare: async () => undefined,
      restart: async () => {
        restarts += 1;
      },
    },
  });
  assert.equal(client.nativeQwenStatus(), 'ready');
  await client.restartNativeQwen();
  assert.equal(restarts, 1);
});

test('the explicitly selected Plugin-engine client constructs only on use and maps one local turn onto the existing panel event vocabulary', async () => {
  let factories = 0;
  let eventSink: ((chatId: string) => ToolEventSink) | undefined;
  const client = new PluginEngineChatClient({
    createRuntime: async (events) => {
      factories += 1;
      eventSink = events;
      return runtime(events);
    },
    models: async () => [{ id: 'local:latest', label: 'Local', efforts: ['auto', 'low'] }],
    createTurnId: () => TURN_ID,
    now: () => 100,
  });

  assert.equal(factories, 0);
  const providers = await client.providers();
  assert.equal(factories, 1);
  assert.deepEqual(
    providers.map((provider) => [provider.id, provider.locality, provider.models[0]?.id]),
    [[PLUGIN_ENGINE_CHAT_PROVIDER, 'local', 'local:latest']],
  );

  const chat = await client.createChat('Native beta');
  const events: BridgeEvent[] = [];
  const stop = client.subscribe(chat.id, 0, { onEvent: (event) => events.push(event), onState: () => undefined });
  const started = await client.send(chat.id, {
    text: 'Read my graph.',
    provider: PLUGIN_ENGINE_CHAT_PROVIDER,
    model: 'local:latest',
    effort: 'low',
    context: {},
  });
  assert.deepEqual(started, { turnId: TURN_ID, queued: false, queuePosition: 0 });
  await settled();
  stop();

  assert.equal(eventSink !== undefined, true);
  assert.deepEqual(
    events.map((event) => [event.type, event.turnId]),
    [
      ['turn.start', TURN_ID],
      ['tool.start', TURN_ID],
      ['tool.end', TURN_ID],
      ['thinking.delta', TURN_ID],
      ['text.delta', TURN_ID],
      ['turn.end', TURN_ID],
    ],
  );
  const state = await client.chat(chat.id);
  assert.equal(state.busy, false);
  assert.deepEqual(
    state.messages.map((message) => [message.role, message.parts[0]]),
    [
      ['user', { type: 'text', text: 'Read my graph.' }],
      ['assistant', { type: 'text', text: 'Local answer.' }],
    ],
  );
});

test('the Plugin-engine client refuses files (and images for text-only models) and exposes no native save route', async () => {
  const client = new PluginEngineChatClient({
    createRuntime: async (events) => runtime(events),
    models: async () => [{ id: 'local:latest', label: 'Local', efforts: ['auto'] }],
    createTurnId: () => TURN_ID,
  });
  const chat = await client.createChat('Native beta');
  await assert.rejects(
    () =>
      client.send(chat.id, {
        text: 'Attached',
        attachments: [{ type: 'file', name: 'note.txt', text: 'not sent' }],
        provider: PLUGIN_ENGINE_CHAT_PROVIDER,
        model: 'local:latest',
        effort: 'auto',
        context: {},
      }),
    /accept images only, not files/,
  );
  await assert.rejects(
    () =>
      client.send(chat.id, {
        text: 'What is in this picture?',
        attachments: [{ type: 'image', name: 'a.png', mediaType: 'image/png', data: 'iVBORw0KGgo=' }],
        provider: PLUGIN_ENGINE_CHAT_PROVIDER,
        model: 'local:latest',
        effort: 'auto',
        context: {},
      }),
    /reads text only/,
    'an image is refused when the client has no image-capable model',
  );
  assert.deepEqual(await client.saveChat(), { messages: 0 });
  assert.deepEqual(await client.settings(), { autoApprove: { writes: false, edits: false, deletes: false } });
});

test('the existing Global prompt UI is backed by plugin-owned instructions and rules', async () => {
  let instruction: { text: string; updatedAt: number } | null = null;
  let rule: { text: string; updatedAt: number } | null = null;
  let factories = 0;
  const client = new PluginEngineChatClient({
    createRuntime: async () => {
      factories += 1;
      return {
        instructions: {
          read: async () => instruction,
          save: async (text: string) => {
            instruction = text === '' ? null : { text, updatedAt: 10 };
            return instruction;
          },
        },
        rules: {
          read: async () => rule,
          save: async (text: string | null) => {
            rule = text === null ? null : { text, updatedAt: 11 };
            return rule;
          },
        },
      } as unknown as PluginEngineNativeReadOnlyRuntime;
    },
    models: async () => [],
  });

  const initial = await client.instructions();
  assert.equal(initial.text, '');
  assert.equal(initial.rulesEdited, false);
  const savedInstructions = await client.saveInstructions('Answer in Ukrainian.');
  assert.equal(savedInstructions.text, 'Answer in Ukrainian.');
  const savedRules = await client.saveRules('Use concise answers.');
  assert.equal(savedRules.rules, 'Use concise answers.');
  assert.equal(savedRules.rulesEdited, true);
  assert.ok(factories >= 3, 'saving invalidates the runtime so the next turn gets the new system text');
});

test('a direct DB privacy save rebuilds the native runtime before the next turn', async () => {
  let factories = 0;
  const client = new PluginEngineChatClient({
    createRuntime: async (events) => {
      factories += 1;
      return runtime(events);
    },
    models: async () => [],
  });

  await client.prepare();
  assert.equal(factories, 1);
  assert.equal(await client.updatePrivacy(async () => 'saved'), 'saved');
  await client.prepare();
  assert.equal(factories, 2);
});

test('the Plugin-engine client cancels its single local turn and emits a cancelled end event', async () => {
  let exists = false;
  let began!: () => void;
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });
  const client = new PluginEngineChatClient({
    createRuntime: async () =>
      ({
        chats: {
          create: async (title: string) => {
            exists = true;
            return { version: 1, id: CHAT_ID, title, createdAt: 1, updatedAt: 1, messageCount: 0 };
          },
          list: async () => [],
          read: async () =>
            exists
              ? {
                  meta: { version: 1, id: CHAT_ID, title: 'Native beta', createdAt: 1, updatedAt: 1, messageCount: 0 },
                  messages: [],
                }
              : null,
        },
        turnRunner: {
          run: async (input: { signal: AbortSignal }) => {
            began();
            await new Promise<void>((_resolve, reject) =>
              input.signal.addEventListener(
                'abort',
                () => reject(Object.assign(new Error('stopped'), { name: 'AbortError' })),
                { once: true },
              ),
            );
            throw new Error('unreachable');
          },
        },
        removeChat: async () => undefined,
      }) as unknown as PluginEngineNativeReadOnlyRuntime,
    models: async () => [{ id: 'local:latest', label: 'Local', efforts: ['auto'] }],
    createTurnId: () => TURN_ID,
    now: () => 100,
  });
  const chat = await client.createChat('Native beta');
  const events: BridgeEvent[] = [];
  const stop = client.subscribe(chat.id, 0, { onEvent: (event) => events.push(event), onState: () => undefined });
  await client.send(chat.id, {
    text: 'Stop me.',
    provider: PLUGIN_ENGINE_CHAT_PROVIDER,
    model: 'local:latest',
    effort: 'auto',
    context: {},
  });
  await started;
  assert.deepEqual(await client.cancel(chat.id), { cancelled: true });
  await settled();
  stop();
  assert.deepEqual(
    events.map((event) => [event.type, event.data.stopReason]),
    [
      ['turn.start', undefined],
      ['error', undefined],
      ['turn.end', 'cancelled'],
    ],
  );
  assert.deepEqual(await client.cancel(chat.id), { cancelled: false });
});

test('the Plugin-engine client maps native review cards onto existing request, resolution, and notice events', async () => {
  const decisions: ApprovalResponse[] = [];
  const client = new PluginEngineChatClient({
    createRuntime: async (_events, review) => reviewRuntime(review, decisions),
    models: async () => [{ id: 'local:latest', label: 'Local', efforts: ['auto'] }],
    createTurnId: () => TURN_ID,
    createApprovalId: () => APPROVAL_ID,
    now: () => 100,
  });
  const chat = await client.createChat('Native beta');
  const events: BridgeEvent[] = [];
  const stop = client.subscribe(chat.id, 0, { onEvent: (event) => events.push(event), onState: () => undefined });
  await client.send(chat.id, {
    text: 'Read the plan.',
    provider: PLUGIN_ENGINE_CHAT_PROVIDER,
    model: 'local:latest',
    effort: 'auto',
    context: {},
  });
  await settled();

  const request = events.find((event) => event.type === 'approval.request');
  assert.equal(request?.data.id, APPROVAL_ID);
  assert.equal(request?.turnId, TURN_ID);
  assert.deepEqual(await client.decide(APPROVAL_ID, 'apply', { accepted: ['0'] }), { ok: true });
  assert.deepEqual(
    await client.decide(APPROVAL_ID, 'apply', { accepted: ['0'] }),
    { ok: false },
    'a duplicate answer cannot resolve a card twice',
  );
  await settled();
  stop();

  assert.deepEqual(
    decisions.map((response) => [response.view.id, response.decision.decision, response.decision.accepted]),
    [[APPROVAL_ID, 'apply', ['0']]],
  );
  assert.deepEqual(
    events
      .filter((event) => event.type.startsWith('approval.'))
      .map((event) => [event.type, event.data.id, event.turnId]),
    [
      ['approval.request', APPROVAL_ID, TURN_ID],
      ['approval.applying', APPROVAL_ID, TURN_ID],
      ['approval.resolved', APPROVAL_ID, TURN_ID],
    ],
  );
});

test('the native decision adapter keeps a user denial distinct from Abort question', async () => {
  for (const [answer, reason, outcome] of [
    ['reject', 'user', 'rejected'],
    ['abort', 'aborted', 'aborted'],
  ] as const) {
    const decisions: ApprovalResponse[] = [];
    const client = new PluginEngineChatClient({
      createRuntime: async (_events, review) => reviewRuntime(review, decisions),
      models: async () => [{ id: 'local:latest', label: 'Local', efforts: ['auto'] }],
      createTurnId: () => TURN_ID,
      createApprovalId: () => APPROVAL_ID,
    });
    const chat = await client.createChat('Native beta');
    const events: BridgeEvent[] = [];
    const stop = client.subscribe(chat.id, 0, { onEvent: (event) => events.push(event), onState: () => undefined });
    await client.send(chat.id, {
      text: 'Read the plan.',
      provider: PLUGIN_ENGINE_CHAT_PROVIDER,
      model: 'local:latest',
      effort: 'auto',
      context: {},
    });
    await settled();
    assert.deepEqual(await client.decide(APPROVAL_ID, answer), { ok: true }, answer);
    await settled();
    stop();

    assert.deepEqual(
      decisions.map((response) => response.decision.reason),
      [reason],
      answer,
    );
    assert.equal(
      events.some((event) => event.type === 'approval.resolved' && event.data.outcome === outcome),
      true,
      answer,
    );
  }
});

test('stopping or deleting a native chat resolves a waiting review as aborted instead of leaving its turn blocked', async () => {
  for (const action of ['stop', 'delete'] as const) {
    const decisions: ApprovalResponse[] = [];
    const client = new PluginEngineChatClient({
      createRuntime: async (_events, review) => reviewRuntime(review, decisions),
      models: async () => [{ id: 'local:latest', label: 'Local', efforts: ['auto'] }],
      createTurnId: () => TURN_ID,
      createApprovalId: () => APPROVAL_ID,
    });
    const chat = await client.createChat('Native beta');
    const events: BridgeEvent[] = [];
    const stop = client.subscribe(chat.id, 0, { onEvent: (event) => events.push(event), onState: () => undefined });
    await client.send(chat.id, {
      text: 'Read the plan.',
      provider: PLUGIN_ENGINE_CHAT_PROVIDER,
      model: 'local:latest',
      effort: 'auto',
      context: {},
    });
    await settled();
    if (action === 'stop') assert.deepEqual(await client.cancel(chat.id), { cancelled: true });
    else assert.deepEqual(await client.deleteChat(chat.id), { deleted: true });
    await settled();
    stop();

    assert.deepEqual(
      decisions.map((response) => response.decision.reason),
      ['aborted'],
      action,
    );
    assert.equal(
      events.some((event) => event.type === 'approval.resolved' && event.data.outcome === 'aborted'),
      true,
      action,
    );
    assert.equal(
      events.some((event) => event.type === 'notice' && /Nothing more was sent/.test(String(event.data.message))),
      true,
      action,
    );
    assert.equal(
      events.some((event) => event.type === 'turn.end' && event.data.stopReason === 'cancelled'),
      true,
      action,
    );
  }
});
