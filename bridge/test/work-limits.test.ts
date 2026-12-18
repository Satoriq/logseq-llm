import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readWorkLimits } from '../../core/src/contracts/work-limits.ts';
import { cliBudget, toolBudget } from '../src/providers/cli-budget.ts';
import { runToolLoop } from '../src/providers/api-provider/tool-loop.ts';
import { graphReadScope, retryGraphRead } from '../src/tools/logseq-cli/retry.ts';

function turn(apiToolRounds = 0) {
  return {
    limits: readWorkLimits({ apiToolRounds }),
    signal: new AbortController().signal,
    model: 'future',
    messages: [],
    emit: () => {},
    effort: 'auto' as const,
    web: false,
    chatId: 'chat',
    turnId: 'turn',
  };
}
test('CLI budgets respect the reported window, lower overrides and room for conversation', () => {
  const request = { ...turn(), contextWindowTokens: 1_000_000 };
  assert.equal(cliBudget(request, 'claude', false).attachedChars, 750_000);
  request.limits.cliWindowTokens = 100_000;
  assert.equal(cliBudget(request, 'claude', false).memoryChars, 15_000);
  assert.equal(toolBudget({ ...request, provider: { id: 'codex' } }), 15_000);
  request.contextWindowTokens = 50_000;
  assert.equal(cliBudget(request, 'codex', false).memoryChars, 7500);
  assert.throws(() => readWorkLimits({ attachedPercent: 95, memoryPercent: 5 }));
  assert.throws(() => readWorkLimits({ retryAttempts: -1 }));
});
test('zero permits an API loop beyond 20 rounds and a configured stop is explicit', async () => {
  async function loop(limit: number) {
    let count = 0;
    await runToolLoop({
      request: turn(limit),
      providerId: 'api',
      onStep: () => {},
      session: {
        step: async () => ({
          inputTokens: 1,
          outputTokens: 1,
          stop: 'end',
          toolCalls: ++count > 21 ? [] : [{ name: 'read', id: '1', arguments: {} }],
        }),
        addResults: () => {},
      },
      runTool: async ({ id, name }) => ({ id, name, isError: false, text: 'ok' }),
    });
    return count;
  }
  assert.equal(await loop(0), 22);
  await assert.rejects(loop(2), /limit reached after 2 rounds/);
});
test('graph timeouts announce each retry and cancellation prevents another attempt', async () => {
  const messages: string[] = [];
  const controller = new AbortController();
  let calls = 0;
  const read = async () => ({
    ok: ++calls === 3,
    exitCode: 1,
    json: null,
    stdout: '',
    stderr: 'timed out',
    durationMs: 10,
  });
  await graphReadScope.run({ notice: (message) => messages.push(message), signal: controller.signal }, async () => {
    assert.equal((await retryGraphRead(read, 2)).ok, true);
    assert.equal(messages.length, 2);
    controller.abort();
    await assert.rejects(retryGraphRead(read, 2), /abort/i);
    assert.equal(calls, 3);
  });
});

test('a paid round extension resumes the same session once, then asks again', async () => {
  const { limitQuestion, LimitDeclined } = await import('../src/chats/limit-question.ts');
  const { ApprovalQueue } = await import('../../core/src/approvals/approval-queue.ts');
  const request = turn(1);
  let questions = 0;
  let calls = 0;
  const tools: string[] = [];
  const received: string[] = [];
  const approvals = new ApprovalQueue({
    requireUi: false,
    events: () => ({
      append(type, data): void {
        if (type !== 'approval.request' || !('alwaysAsk' in data)) return;
        assert.equal(data.alwaysAsk, true);
        assert.equal(data.tool, 'continue_api_rounds');
        assert.equal(approvals.decide(data.id, 'apply-all'), false);
        approvals.decide(data.id, ++questions === 1 ? 'apply' : 'reject');
      },
    }),
  });
  await assert.rejects(
    runToolLoop({
      request: { ...request, askLimit: limitQuestion(approvals, request) },
      providerId: 'api',
      onStep: () => {},
      session: {
        step: async () => ({
          inputTokens: 1,
          outputTokens: 1,
          stop: 'end',
          toolCalls: [{ name: 'write', id: String(++calls), arguments: {} }],
        }),
        addResults: (results) => received.push(results[0]!.id),
      },
      runTool: async ({ id, name }) => {
        tools.push(id);
        return { id, name, text: 'done', isError: false };
      },
    }),
    LimitDeclined,
  );
  assert.equal(questions, 2);
  assert.equal(calls, 2);
  assert.deepEqual(tools, ['1', '2']);
  assert.deepEqual(received, tools);
  assert.deepEqual(approvals.pending(request.chatId), []);
});

test('a manual retry allows exactly one more graph read', async () => {
  let calls = 0;
  let questions = 0;
  const answer = await graphReadScope.run(
    {
      notice: () => {},
      askLimit: async (question) => {
        assert.equal(question.kind, 'read');
        return ++questions === 1;
      },
    },
    () =>
      retryGraphRead(
        async () => ({ ok: false, exitCode: 1, json: null, stdout: '', stderr: 'ETIMEDOUT', durationMs: ++calls }),
        0,
      ),
  );
  assert.equal(answer.ok, false);
  assert.equal(calls, 2);
  assert.equal(questions, 2);
});
