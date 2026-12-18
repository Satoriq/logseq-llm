import type { ApprovalDecision } from '../../../../core/src/contracts/approval.ts';
import { MAX_FAILURE_DETAIL_CHARS } from '../../../../core/src/shared/text-limits.ts';
import { quoteText } from '../graph-write-text.ts';
import { autoApproveCategoryOf } from './approval-policy.ts';
import { AbortedApply } from './batch-apply.ts';

const CHANGE_NOUN = { writes: 'changes', edits: 'edits', deletes: 'deletions' } as const;

const NOT_APPLIED_MESSAGES: Partial<Record<NonNullable<ApprovalDecision['reason']>, string>> = {
  timeout: 'No answer from the user within the time limit; nothing was changed.',
  'no-panel':
    "The user can't see approval cards right now (their Logseq AI panel isn't open on this chat or needs an update); nothing was changed. Tell them, and don't retry until they say so.",
  aborted: "The user aborted this change before it was applied; nothing was changed. Don't retry it unless they ask.",
  cancelled: 'The user stopped this turn; nothing was changed.',
};

/** What the model is told when a card ended without being applied. */
function notAppliedMessage({ reason, note }: ApprovalDecision): string {
  const message = reason && NOT_APPLIED_MESSAGES[reason];
  if (message) return message;

  const userNote = note ? ` Their note: ${quoteText(note, MAX_FAILURE_DETAIL_CHARS)}` : '';
  return `The user rejected this change; nothing was changed.${userNote} Don't retry the same change unless they ask.`;
}

type UnappliedChange = { outcome: 'rejected' | 'aborted' | 'failed'; detail: string; message: string };

export function rejection(decision: ApprovalDecision): UnappliedChange {
  return {
    outcome: decision.reason === 'aborted' ? 'aborted' : 'rejected',
    detail: (decision.reason === 'user' ? decision.note : decision.reason) ?? 'rejected',
    message: notAppliedMessage(decision),
  };
}

export function applyFailure(toolName: string, error: Error): UnappliedChange {
  if (!(error instanceof AbortedApply)) {
    return { outcome: 'failed', detail: error.message, message: `Logseq refused the change: ${error.message}` };
  }

  const { done, total } = error;
  const changes = CHANGE_NOUN[autoApproveCategoryOf(toolName) ?? 'writes'];
  const progress =
    done === 0 ? 'nothing was changed' : `${done} of ${total} ${changes} had been applied, the rest were not`;
  return {
    outcome: 'aborted',
    detail: done === 0 ? 'nothing applied' : `${done} of ${total} applied`,
    message: `The user aborted this change: ${progress}. Don't retry it unless they ask.`,
  };
}
