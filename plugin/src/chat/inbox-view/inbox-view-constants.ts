import { STATE_CLASS } from '../../shared/dom/state-classes.ts';
import type { Job } from '../../contracts/plugin-contracts';

export const INBOX_CLASS = {
  root: 'lsai-inbox',
  collapsed: 'lsai-collapsed',
  head: 'lsai-inbox-head',
  count: STATE_CLASS.hint,
  list: 'lsai-inbox-list',
  job: 'lsai-job',
  jobHead: 'lsai-job-head',
  jobText: 'lsai-linkbtn lsai-job-text',
  state: 'lsai-card-state',
  reply: 'lsai-body lsai-job-reply',
  warnings: 'lsai-warnings',
  status: 'lsai-card-status',
  actions: 'lsai-card-actions',
  openChat: 'lsai-linkbtn lsai-job-chat',
  reject: 'lsai-reject',
  apply: 'lsai-apply',
} as const;

/** Each request's row carries its state as a class, e.g. `lsai-job-draft`. */
export const jobStateClass = (state: Job['state']): string => `lsai-job-${state}`;

export const INBOX_ICON = { name: 'chevron', size: 14 } as const;

export const INBOX_TEXT = {
  refreshFailed: 'Could not refresh the Inbox. Pending requests may be out of date.',
  title: 'Inbox',
  toggleTitle: 'Show or hide the Inbox',
  openNoteTitle: (page: string) => (page ? `Open this note on "${page}"` : 'Open this note'),
  openChat: 'Open chat',
  openChatTitle: 'See how this answer came about, or carry on from it',
  warning: (warning: string) => `⚠ ${warning}`,
  state: {
    queued: 'Waiting…',
    working: 'Working…',
    applying: 'Saving…',
    backlog: 'Found while nothing was listening',
    failed: "Didn't finish",
  } as Partial<Record<Job['state'], string>>,
  action: {
    reject: { label: 'Reject', title: 'Throw this draft away' },
    apply: { label: 'Apply', title: 'Save this as a reply to your note' },
    dismiss: { label: 'Dismiss', title: 'Leave this request unanswered' },
    run: { label: 'Run', title: 'Send this request to the model' },
  },
} as const;
