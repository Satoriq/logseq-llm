import type { Job } from '../../contracts/plugin-contracts';
import { INBOX_CLASS, INBOX_TEXT } from './inbox-view-constants.ts';
import { WHITESPACE_RUN } from '../../../../core/src/shared/text-patterns.ts';

/** What the Bridge can do with a request: save its draft, throw it away, or send it to the model. */
export type InboxDecision = 'apply' | 'reject' | 'run';

export type JobActionName = keyof typeof INBOX_TEXT.action;

export type JobAction = { name: JobActionName; decision: InboxDecision; className: string };

const JOB_ACTIONS: Record<JobActionName, JobAction> = {
  reject: { name: 'reject', decision: 'reject', className: INBOX_CLASS.reject },
  apply: { name: 'apply', decision: 'apply', className: INBOX_CLASS.apply },
  dismiss: { name: 'dismiss', decision: 'reject', className: INBOX_CLASS.reject },
  run: { name: 'run', decision: 'run', className: INBOX_CLASS.apply },
};

/** A draft waits for Apply or Reject; a request that never ran, or stopped, can be run or dismissed. */
export function jobActions(state: Job['state']): readonly JobAction[] {
  if (state === 'draft') return [JOB_ACTIONS.reject, JOB_ACTIONS.apply];
  if (state === 'backlog' || state === 'failed') return [JOB_ACTIONS.dismiss, JOB_ACTIONS.run];

  return [];
}

/** The state line; a request waiting on a change card lets the card say it. */
export function jobStateText(job: Job): string | null {
  return job.card ? null : (INBOX_TEXT.state[job.state] ?? null);
}

/** The request as one line, however it was written in the note. */
export function requestText(text: string): string {
  return text.replace(WHITESPACE_RUN, ' ').trim();
}

/** The chat behind a request, once it has one to show: a queued request has none yet. */
export function jobChatId(job: Job): string | null {
  return job.chatId && job.state !== 'queued' ? job.chatId : null;
}

/** A draft's reply, shown for review before Apply writes it into the graph. */
export function draftReply(job: Job): string | null {
  return job.state === 'draft' && job.reply !== undefined ? job.reply : null;
}
