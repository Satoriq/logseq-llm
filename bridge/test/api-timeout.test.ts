import { WORK_DEFAULTS } from '../../core/src/contracts/work-limits.ts';
import assert from 'node:assert/strict';
import { isEventType } from '../../core/src/contracts/bridge-events.ts';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { AuditLog } from '../src/observability/audit-log/index.ts';
import { ChatStore } from '../src/chats/chat-store/index.ts';
import { TurnRunner } from '../src/chats/turn-runner/index.ts';
import type { ModelInfo, Provider, TurnRequest, TurnResult } from '../src/providers/provider-types.ts';

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

class WaitingProvider implements Provider {
  readonly label = 'Waiting test provider';
  readonly locality = 'cloud' as const;
  readonly id: string;

  constructor(id: string) {
    this.id = id;
  }

  async models(): Promise<ModelInfo[]> {
    return [{ id: 'wait', label: 'Wait', efforts: ['auto'] }];
  }

  async runTurn(req: TurnRequest): Promise<TurnResult> {
    await new Promise<void>((resolve) => {
      if (req.signal.aborted) return resolve();
      req.signal.addEventListener('abort', () => resolve(), { once: true });
    });
    return { stopReason: 'cancelled' };
  }
}

class ApiWaitingProvider extends WaitingProvider {
  readonly api = true as const;
}

async function setup(provider: Provider, stopAtApiTimeout = true): Promise<{ turns: TurnRunner; chatId: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'lsai-api-timeout-'));
  const store = new ChatStore(dir);
  const chat = await store.create('Timeout');
  const turns = new TurnRunner({
    store,
    providers: [provider],
    audit: new AuditLog(join(dir, 'audit.jsonl')),
    epoch: 'api-timeout-test',
    // Short only for this test. Production gets its value from Settings (60 minutes by default).
    limits: async () => ({ ...WORK_DEFAULTS, stopAtApiTimeout }),
    apiTimeoutMs: async () => 80,
  });
  return { turns, chatId: chat.id };
}

const input = (providerId: string) => ({
  text: 'wait',
  providerId,
  model: 'wait',
  effort: 'auto' as const,
  contextUuids: [],
});

async function waitForEvent(turns: TurnRunner, chatId: string, type: string): Promise<Record<string, unknown>> {
  for (let i = 0; i < 100; i++) {
    const event = turns
      .eventLog(chatId)
      .since(0)
      .events.find((item) => item.type === type);
    if (event) return event.data;
    await pause(5);
  }
  assert.fail(`did not receive ${type}`);
}

test('an API-key turn warns, then stops at its configured safety deadline', async () => {
  const { turns, chatId } = await setup(new ApiWaitingProvider('api'));
  const started = await turns.start(chatId, input('api'));
  const warning = await waitForEvent(turns, chatId, 'turn.timeout.warning');
  assert.equal(typeof warning.elapsedMs, 'number');
  assert.ok(Number(warning.remainingMs) > 0);
  assert.equal(
    turns.timeoutWarning(chatId)?.turnId,
    started.turnId,
    'a reconnecting panel can recover the action card',
  );
  await started.done;

  const events = turns.eventLog(chatId).since(0).events;
  assert.ok(events.some((event) => event.type === 'notice' && /accidental loop/.test(String(event.data.message))));
  assert.equal(events.at(-1)?.type, 'turn.end');
  assert.equal(events.filter(isEventType('turn.end')).at(-1)?.data.stopReason, 'timeout');
});

test('Continue without a time limit disables the deadline only for that API turn', async () => {
  const { turns, chatId } = await setup(new ApiWaitingProvider('api'));
  const started = await turns.start(chatId, input('api'));
  await waitForEvent(turns, chatId, 'turn.timeout.warning');

  assert.equal(
    turns.continueWithoutTimeout(chatId, 'not-this-turn'),
    false,
    'a stale warning cannot affect a later reply',
  );
  assert.equal(turns.continueWithoutTimeout(chatId, started.turnId), true);
  assert.equal(turns.timeoutWarning(chatId), undefined, 'there is no stale warning once the user opted out');
  await pause(130);
  assert.equal(turns.isBusy(chatId), true, 'it outlives the original 80 ms deadline');
  assert.equal(turns.cancel(chatId), true);
  await started.done;

  const events = turns.eventLog(chatId).since(0).events;
  assert.ok(events.some((event) => event.type === 'turn.timeout.continued'));
  assert.equal(events.filter(isEventType('turn.end')).at(-1)?.data.stopReason, 'cancelled');
});

test('CLI, local and test providers do not receive the API safety deadline', async () => {
  const { turns, chatId } = await setup(new WaitingProvider('cli'));
  const started = await turns.start(chatId, input('cli'));
  await pause(130);
  assert.equal(turns.isBusy(chatId), true);
  assert.ok(
    !turns
      .eventLog(chatId)
      .since(0)
      .events.some((event) => event.type === 'turn.timeout.warning'),
  );
  turns.cancel(chatId);
  await started.done;
});

test('the default API timeout warns without aborting or launching a duplicate request', async () => {
  const { turns, chatId } = await setup(new ApiWaitingProvider('api'), false);
  const started = await turns.start(chatId, input('api'));
  await waitForEvent(turns, chatId, 'notice');
  assert.equal(turns.isBusy(chatId), true);
  assert.equal(turns.timeoutWarning(chatId), undefined);
  assert.equal(turns.cancel(chatId), true);
  await started.done;
  assert.equal(
    turns.eventLog(chatId).since(0).events.filter(isEventType('turn.end')).at(-1)?.data.stopReason,
    'cancelled',
  );
});
