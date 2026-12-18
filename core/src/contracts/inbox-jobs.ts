import type { ApprovalView } from './approval.ts';

/** An @ai request in your notes, as the Bridge's worker keeps it and the panel's Inbox shows it. */
export type JobState = 'backlog' | 'queued' | 'working' | 'draft' | 'applying' | 'applied' | 'rejected' | 'failed';

export type Job = {
  id: string;
  /** The block and its text: an unchanged request isn't answered twice. */
  key: string;
  block: string;
  page: string;
  text: string;
  comment: boolean;
  /** The block or page around it, for the model. Ids only. */
  context: string[];
  /** What the panel's note index found for the question. Ids only; re-read when answering. */
  found?: { uuid: string; ordinal: number }[];
  /** New requests answer directly in the note. Missing means a pre-direct-reply Inbox item. */
  flow?: 'reply';
  state: JobState;
  createdAt: number;
  updatedAt: number;
  chatId?: string;
  reply?: string;
  warnings?: string[];
  /** Kept only to display Inbox items made by older bridge versions. */
  card?: ApprovalView;
  /** Why it stopped, or why it's waiting. */
  note?: string;
};
