import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AuditLog } from '../src/observability/audit-log/index.ts';
import { ChatStore, messageText } from '../src/chats/chat-store/index.ts';
import { TurnRunner } from '../src/chats/turn-runner/index.ts';
import { EchoProvider } from '../src/providers/echo-provider.ts';

async function runner(): Promise<{ store: ChatStore; turns: TurnRunner; chatId: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'lsai-queue-'));
  const store = new ChatStore(dir);
  const chat = await store.create('Queue');
  return {
    store,
    // Slow enough that the two follow-ups are certainly accepted while the first is active.
    turns: new TurnRunner({
      store,
      providers: [new EchoProvider(15)],
      audit: new AuditLog(join(dir, 'audit.jsonl')),
      epoch: 'queue-test',
    }),
    chatId: chat.id,
  };
}

const input = (text: string) => ({
  text,
  providerId: 'echo',
  model: 'echo',
  effort: 'auto' as const,
  contextUuids: [],
});

test('one chat runs accepted follow-ups in FIFO order', async () => {
  const { store, turns, chatId } = await runner();
  const first = await turns.start(chatId, input('first task'));
  // Separate clients can submit at almost the same instant. They must not overwrite one another.
  const [second, third, fourth] = await Promise.all(
    ['second task', 'third task', 'fourth task'].map((text) => turns.start(chatId, input(text))),
  );
  assert.ok(second);
  assert.ok(third);
  assert.ok(fourth);

  assert.equal(first.queued, false);
  assert.deepEqual(
    [second.queued, second.queuePosition, third.queued, third.queuePosition, fourth.queued, fourth.queuePosition],
    [true, 1, true, 2, true, 3],
  );
  assert.deepEqual(
    (await store.get(chatId))?.queue?.map((item) => item.text),
    ['second task', 'third task', 'fourth task'],
    'the pending work is durable before it starts',
  );

  await Promise.all([first.done, second.done, third.done, fourth.done]);
  const messages = await store.messages(chatId);
  assert.deepEqual(
    messages.map((message) => `${message.role}:${messageText(message)}`),
    [
      'user:first task',
      'assistant:You said: first task',
      'user:second task',
      'assistant:You said: second task',
      'user:third task',
      'assistant:You said: third task',
      'user:fourth task',
      'assistant:You said: fourth task',
    ],
  );
  assert.deepEqual((await store.get(chatId))?.queue ?? [], []);

  const events = turns.eventLog(chatId).since(0).events;
  assert.deepEqual(
    events.filter((event) => event.type === 'turn.queued').map((event) => event.data.position),
    [1, 2, 3],
  );
  assert.equal(events.filter((event) => event.type === 'turn.start').length, 4);
  assert.equal(events.filter((event) => event.type === 'turn.end').length, 4);
});

test('a persisted queue resumes when the bridge starts again', async () => {
  const { store, turns, chatId } = await runner();
  await store.update(chatId, {
    queue: [
      {
        id: 'saved-turn',
        queuedAt: Date.now(),
        text: 'finish after restart',
        providerId: 'echo',
        model: 'echo',
        effort: 'auto',
        contextUuids: [],
      },
    ],
  });

  await turns.resumeQueues();
  for (let i = 0; i < 100 && turns.isBusy(chatId); i++) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual((await store.messages(chatId)).map(messageText), [
    'finish after restart',
    'You said: finish after restart',
  ]);
  assert.deepEqual((await store.get(chatId))?.queue ?? [], []);
});
