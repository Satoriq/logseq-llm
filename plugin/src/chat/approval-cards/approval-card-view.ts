import { isLimitAction, UNDONE_DETAIL } from '../../../../core/src/contracts/approval.ts';
import type { ApprovalOutcome, ApprovalPreviewBody, ApprovalView } from '../../../../core/src/contracts/approval.ts';
import { APPROVAL_TEXT, OUTLINE_INDENT } from './approval-cards-constants.ts';
import type { PendingApproval } from './types';

const OUTLINE_LIST_ITEM = /^(\s*)-\s+(.*)$/;

/** A change to the graph, a question for a cloud model, or blocks that matched a banned word. */
export type ApprovalKind = PendingApproval['kind'];

/** What a card's buttons can answer. */
export type CardDecision = 'apply' | 'reject' | 'apply-all' | 'abort';

const CONSULT_TOOL = 'consult_cloud';
const DELETE_TOOLS: ReadonlySet<string> = new Set(['remove_blocks', 'remove_pages']);
/** Abort can stop these between items; any other change runs in one step. */
const BATCH_TOOLS: ReadonlySet<string> = new Set(['remove_pages']);

/** "Apply all" sends like Apply, so the table only needs the three answers. */
const SENDING_STATE: Record<ApprovalKind, Record<Exclude<CardDecision, 'apply-all'>, string>> = {
  limit: { apply: 'continuing…', reject: 'stopping…', abort: 'stopping…' },
  change: { apply: 'applying…', reject: 'rejecting…', abort: 'aborting…' },
  consult: { apply: 'sending…', reject: 'rejecting…', abort: 'aborting…' },
  banned: { apply: 'sending…', reject: 'denying…', abort: 'stopping…' },
};

const RESOLVED_STATE: Record<ApprovalKind, Record<ApprovalOutcome, string>> = {
  limit: { applied: 'continued', rejected: 'declined', failed: 'failed', aborted: 'stopped' },
  change: { applied: 'applied', rejected: 'not applied', failed: 'failed', aborted: 'aborted' },
  consult: { applied: 'answered', rejected: 'not sent', failed: 'failed', aborted: 'aborted' },
  banned: {
    applied: 'sent with your choices',
    rejected: 'nothing sent',
    failed: 'nothing sent',
    aborted: 'question stopped',
  },
};

export function approvalKind(view: ApprovalView): ApprovalKind {
  if (isLimitAction(view.tool)) return 'limit';
  if (view.tool === CONSULT_TOOL) return 'consult';

  return view.body.kind === 'banned' ? 'banned' : 'change';
}

/** A safe snapshot for a review tray or badge; decisions always stay on the original card. */
export function pendingApproval(view: ApprovalView, state: PendingApproval['state']): PendingApproval {
  return {
    id: view.id,
    title: view.title,
    target: view.target,
    tool: view.tool,
    warnings: [...view.warnings],
    reviewable: view.auto !== true,
    kind: approvalKind(view),
    state,
  };
}

/** "Update current journal" as its verb, bold on the card, and the rest. */
export function splitTitle(title: string): { verb: string; rest: string } {
  const [verb = '', ...rest] = title.split(' ');
  return { verb, rest: ` ${rest.join(' ')}` };
}

/** A diff card's before/after pairs, or null for any other body. */
export function diffPairs(body: ApprovalPreviewBody): readonly { before: string; after: string }[] | null {
  if (body.kind === 'diffs') return body.items;
  if (body.kind === 'diff') return [{ before: body.before, after: body.after }];

  return null;
}

/** "- a\n  - b" as the outline it stands for: each line's text and its indent in pixels. */
export function outlineRows(text: string): { text: string; indentPx: number }[] {
  return text.split('\n').map((line) => {
    const listItem = OUTLINE_LIST_ITEM.exec(line);
    const indent = listItem?.[1]?.length ?? line.length - line.trimStart().length;
    return {
      text: listItem?.[2] ?? line.trimStart(),
      indentPx: Math.floor(indent / OUTLINE_INDENT.spaces) * OUTLINE_INDENT.pixels,
    };
  });
}

export function applyLabel(tool: string): string {
  return DELETE_TOOLS.has(tool) ? APPROVAL_TEXT.action.delete : APPROVAL_TEXT.action.apply;
}

/** Abort can only stop a batch between items, so a single change loses its Abort once it applies. */
export function isBatch(view: ApprovalView): boolean {
  return (view.body.kind === 'diffs' && view.body.items.length > 1) || BATCH_TOOLS.has(view.tool);
}

export function sendingState(kind: ApprovalKind, decision: CardDecision): string {
  return SENDING_STATE[kind][decision === 'apply-all' ? 'apply' : decision];
}

export function applyingState(kind: ApprovalKind): string {
  return kind === 'consult' ? APPROVAL_TEXT.waitingForAnswer : APPROVAL_TEXT.applying;
}

/** The card's head line. A memory saved without asking says what was saved, as it stays folded. */
export function headTitle({ undoable, title, body }: ApprovalView): string {
  if (undoable !== true) return title;
  if (body.kind === 'text') return APPROVAL_TEXT.remembered(body.text);

  const [change] = diffPairs(body) ?? [];
  return change ? APPROVAL_TEXT.memoryUpdated(change.after) : title;
}

/** A change made without asking can be taken back until it already was. */
export function canUndo(view: ApprovalView, outcome: ApprovalOutcome): boolean {
  return view.undoable === true && outcome === 'applied';
}

/** The state of a finished card; an abort with a reason says it. */
export function resolvedState(kind: ApprovalKind, outcome: ApprovalOutcome, detail: string): string {
  if (detail === UNDONE_DETAIL) return APPROVAL_TEXT.undone;

  const state = RESOLVED_STATE[kind][outcome];
  const hasReason = kind !== 'banned' && outcome === 'aborted' && detail !== '' && detail !== outcome;
  return hasReason ? APPROVAL_TEXT.abortedWith(state, detail) : state;
}

/** The line under a finished card: why it failed, what a manual change did, or a banned card's summary. */
export function resolvedStatus(view: ApprovalView, outcome: ApprovalOutcome, detail: string): string {
  if (outcome === 'failed') return APPROVAL_TEXT.failed(detail);
  if (approvalKind(view) === 'limit') return '';
  if (approvalKind(view) === 'banned') return detail;

  return outcome === 'applied' && view.auto !== true ? APPROVAL_TEXT.done(detail) : '';
}

/** "5 changes · 3 applied · 1 not applied · 1 in progress"; `open` counts the unfinished cards. */
export function groupSummary(outcomes: readonly (ApprovalOutcome | null)[]): { text: string; open: number } {
  const applied = outcomes.filter((outcome) => outcome === 'applied').length;
  const notApplied = outcomes.filter((outcome) => outcome !== null && outcome !== 'applied').length;
  const open = outcomes.length - applied - notApplied;
  const { group } = APPROVAL_TEXT;
  const parts = [
    group.changes(outcomes.length),
    applied > 0 && (notApplied > 0 || open > 0) ? group.applied(applied) : '',
    notApplied > 0 ? group.notApplied(notApplied) : '',
    open > 0 ? group.inProgress(open) : '',
  ];
  return { text: parts.join(''), open };
}
