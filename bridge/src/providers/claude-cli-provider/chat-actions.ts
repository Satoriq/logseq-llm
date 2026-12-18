import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import type { ToolApprovalPort } from '../../../../core/src/tools/tool-runner.ts';
import type { TurnRequest } from '../provider-types.ts';
import { cronMatcher, type ChatSchedules } from './chat-schedules.ts';

const text = { type: 'string', minLength: 1, maxLength: 16000 };
const defs = [
  ['PushNotification', 'Display a short local Logseq popup. No external delivery.', objectInput({ text }, ['text'])],
  [
    'AskUserQuestion',
    'Ask a yes/no question in Logseq. For free text, ask in chat and end the turn.',
    objectInput({ text }, ['text']),
  ],
  ['EnterPlanMode', 'Start read-only planning for this turn.', objectInput({})],
  [
    'ExitPlanMode',
    'Submit your plan for explicit approval. Graph edits still require normal permissions.',
    objectInput({ text }, ['text']),
  ],
  [
    'Artifact',
    'Render a local Markdown artifact in the chat. Use fenced SVG or Mermaid for diagrams. No uploads.',
    objectInput({ text }, ['text']),
  ],
  ['ReportFindings', 'Present findings as Markdown in the chat.', objectInput({ text }, ['text'])],
  [
    'CronCreate',
    'Schedule a prompt in this chat with five numeric cron fields in local time. Ends on bridge restart or graph change.',
    objectInput({ text, cron: { type: 'string' }, repeat: { type: 'boolean' } }, ['text', 'cron']),
  ],
  ['CronList', 'List this session’s scheduled prompts.', objectInput({})],
  ['CronDelete', 'Cancel a scheduled prompt or wakeup by ID.', objectInput({ id: { type: 'string' } }, ['id'])],
  [
    'ScheduleWakeup',
    'Schedule a one-time follow-up prompt in this chat after 60–3600 seconds.',
    objectInput({ text, seconds: { type: 'integer', minimum: 60, maximum: 3600 } }, ['text', 'seconds']),
  ],
] as const;
export const CHAT_ACTIONS = defs.map(([name, description, inputSchema]) => ({ name, description, inputSchema }));
export function chatActions(
  turn: TurnRequest,
  sessionId: string,
  approvals: ToolApprovalPort,
  schedules: ChatSchedules,
) {
  const { chatId, turnId, emit, signal } = turn;
  let planning = false;
  return {
    definitions: CHAT_ACTIONS,
    planning: () => planning,
    async run(name: string, args: Record<string, unknown>) {
      if (signal.aborted) throw new Error('Cancelled');
      const body = typeof args.text === 'string' ? args.text.trim() : '';
      if (name === 'CronList') return JSON.stringify(schedules.list(chatId, sessionId));
      if (name === 'EnterPlanMode') {
        planning = true;
        return 'Planning started. Submit your plan with ExitPlanMode.';
      }
      if (planning && (name.startsWith('Cron') || name === 'ScheduleWakeup')) throw new Error('Planning');
      if (name === 'CronDelete')
        return schedules.remove(chatId, sessionId, String(args.id)) ? 'Cancelled' : 'No matching job';
      if (!body || body.length > 16000) throw new Error('Invalid text');
      if (name === 'PushNotification') {
        emit({ type: 'notice', code: 'chat.notification', message: body.slice(0, 300) });
        return 'Sent to Logseq chat';
      }
      if (name === 'Artifact' || name === 'ReportFindings') {
        emit({
          type: 'text.delta',
          text: '\n\n### ' + (name === 'Artifact' ? 'Artifact' : 'Findings') + '\n\n' + body + '\n\n',
        });
        return 'Displayed in chat';
      }
      const scheduling = name === 'ScheduleWakeup' || name === 'CronCreate';
      const repeat = name === 'CronCreate' && args.repeat === true;
      const when =
        name === 'CronCreate'
          ? cronMatcher(String(args.cron))
          : typeof args.seconds === 'number'
            ? args.seconds
            : undefined;
      if (
        name === 'ScheduleWakeup' &&
        (typeof when !== 'number' || !Number.isInteger(when) || when < 60 || when > 3600)
      )
        throw new Error('Invalid delay');
      const timing = name === 'CronCreate' ? String(args.cron) + ' local time' : String(args.seconds) + ' seconds';
      const description = (repeat ? 'Recurring' : 'Once') + ' · ' + timing + '\n' + body;
      const { view, decision } = await approvals.request(chatId, turnId, {
        tool: 'claude_' + name,
        alwaysAsk: true,
        target: 'Claude · this chat',
        title: scheduling
          ? 'Schedule this Claude prompt?'
          : name === 'ExitPlanMode'
            ? 'Approve this plan?'
            : 'Question from Claude',
        body: { kind: 'text', text: scheduling ? description : body },
        warnings: scheduling
          ? ['Runs use your Claude account with web off. Schedules end on Bridge restart or graph change.']
          : [],
      });
      const yes = decision.decision === 'apply' && !signal.aborted;
      approvals.resolved(view, yes ? 'applied' : 'rejected', yes ? 'Accepted' : 'Declined');
      if (!yes) return 'No. Do not proceed.';
      if (scheduling && (typeof when === 'function' || typeof when === 'number'))
        return 'Scheduled ' + schedules.add(turn, sessionId, body, description, when, repeat);
      if (name === 'ExitPlanMode') planning = false;
      return 'Yes';
    },
  };
}
