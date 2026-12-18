import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatActions } from '../src/providers/claude-cli-provider/chat-actions.ts';
import { ChatSchedules, cronMatcher } from '../src/providers/claude-cli-provider/chat-schedules.ts';
import type { TurnRequest } from '../src/providers/provider-types.ts';
import type { ToolApprovalPort } from '../../core/src/tools/tool-runner.ts';

const turn = {
  chatId: 'chat',
  turnId: 'turn',
  model: 'sonnet',
  effort: 'auto',
  signal: new AbortController().signal,
} as TurnRequest;

test('numeric cron supports ranges, lists and steps and rejects invalid schedules', () => {
  const match = cronMatcher('*/15 8,15 * * 1-5');
  assert.ok(match(new Date(2026, 11, 17, 8, 30)));
  assert.ok(!match(new Date(2026, 11, 17, 8, 31)));
  assert.ok(!match(new Date(2026, 11, 19, 8, 30)));
  for (const expr of ['*/0 * * * *', '60 * * * *', 'junk', '* * 0 * *']) assert.throws(() => cronMatcher(expr));
});

test('session schedules isolate chats, retry a busy turn and honor cancellation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  const prompts: string[] = [];
  const jobs = new ChatSchedules(async (_chat, _session, prompt) => {
    prompts.push(prompt);
    return prompts.length === 1 ? 'busy' : true;
  });
  const id = jobs.add(turn, 'session', 'due', 'once', 60, false);
  const cancel = jobs.add(turn, 'session', 'cancel', 'once', 60, false);
  assert.deepEqual(jobs.list('other', 'session'), []);
  assert.equal(jobs.remove('chat', 'other', id), false);
  assert.ok(jobs.remove('chat', 'session', cancel));
  t.mock.timers.tick(60000);
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(15000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(prompts, ['due', 'due']);
  assert.deepEqual(jobs.list('chat', 'session'), []);
  jobs.add(turn, 'session', 'repeat', 'repeat', cronMatcher('* * * * *'), true);
  jobs.clear();
  t.mock.timers.tick(120000);
  assert.equal(prompts.length, 2);
});

test('questions, plans and schedules always require explicit approval', async () => {
  let approve = false;
  const approvals = {
    request: async (_chat: string, _turn: string, view: { alwaysAsk: boolean }) => {
      assert.equal(view.alwaysAsk, true);
      return { view, decision: { decision: approve ? 'apply' : 'reject' } };
    },
    resolved: () => {},
  } as unknown as ToolApprovalPort;
  const jobs = new ChatSchedules(async () => true);
  const actions = chatActions(turn, 'session', approvals, jobs);
  await actions.run('EnterPlanMode', {});
  await actions.run('ExitPlanMode', { text: 'Plan' });
  assert.equal(actions.planning(), true);
  approve = true;
  await actions.run('ExitPlanMode', { text: 'Plan' });
  assert.equal(actions.planning(), false);
  assert.equal(await actions.run('AskUserQuestion', { text: 'Use dates?' }), 'Yes');
  approve = false;
  await actions.run('ScheduleWakeup', { text: 'later', seconds: 60 });
  assert.equal(jobs.list('chat', 'session').length, 0);
  approve = true;
  await actions.run('CronCreate', { text: 'later', cron: '0 8 * * *', repeat: true });
  const [job] = JSON.parse(await actions.run('CronList', {}));
  await actions.run('CronDelete', { id: job.id });
  assert.equal(jobs.list('chat', 'session').length, 0);
});
