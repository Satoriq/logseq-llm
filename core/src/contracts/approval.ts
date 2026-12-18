export const LIMIT_ACTION = {
  rounds: 'continue_api_rounds',
  retry: 'retry_api_request',
  read: 'retry_graph_read',
} as const;

export function isLimitAction(tool: string): boolean {
  return Object.values(LIMIT_ACTION).some((value) => value === tool);
}

/** One individually reviewable banned-words text unit. */
export type ApprovalBannedReviewItem = {
  id: string;
  /** The clipped text a reviewer may see. */
  text: string;
  /** Matching list entries, as the user typed them. */
  matches: string[];
};

/** The content rendered in an approval card. It is safe to share as a structural contract only. */
export type ApprovalPreviewBody =
  | { kind: 'blocks'; text: string }
  | { kind: 'diff'; before: string; after: string }
  | { kind: 'diffs'; items: { before: string; after: string }[] }
  | { kind: 'remove'; text: string }
  | { kind: 'text'; text: string }
  /** Blocks that matched a banned word, each answered Deny or Accept on its own. */
  | { kind: 'banned'; items: ApprovalBannedReviewItem[] };

/** A tool asks for this shape; the runtime decides whether it is manual or auto-applied. */
export type ApprovalRequest = {
  tool: string;
  /** e.g. "Add 3 blocks to \"AI Test\"" */
  title: string;
  /** e.g. "page \"AI Test\", at the end" */
  target: string;
  body: ApprovalPreviewBody;
  warnings: string[];
  /** Set when the current graph's auto-apply policy covers this change. */
  auto?: boolean;
  /** Auto-applied edits/deletes wait first so the user can Abort. */
  graceMs?: number;
  /** Always requires this card; Apply all cannot cover or start from it. */
  alwaysAsk?: boolean;
  /** Saved without asking; the card offers Undo instead. */
  undoable?: boolean;
};

/** An approval request with runtime-only identity and ownership fields. */
export type ApprovalView = ApprovalRequest & {
  id: string;
  chatId: string;
  turnId: string;
  createdAt: number;
};

/** The `detail` of a change that was applied and then taken back with Undo. */
export const UNDONE_DETAIL = 'undone';

export type ApprovalUserDecision = 'apply' | 'reject' | 'apply-all' | 'abort';
export type ApprovalOutcome = 'applied' | 'rejected' | 'failed' | 'aborted';

/** A decision resolves a card; an applying write may retain the abort signal. */
export type ApprovalDecision = {
  decision: 'apply' | 'reject';
  note?: string;
  /** A banned-words card: the item ids the user accepted. */
  accepted?: string[];
  reason?: 'user' | 'timeout' | 'cancelled' | 'auto' | 'no-panel' | 'aborted';
  /** Aborted while a previously accepted change is applying. */
  signal?: AbortSignal;
};

export type ApprovalResponse = { view: ApprovalView; decision: ApprovalDecision };

/** The narrow card request port a future ToolRunner or content-review layer may receive. */
export type ApprovalRequestPort = (
  chatId: string,
  turnId: string,
  request: ApprovalRequest,
) => Promise<ApprovalResponse>;

export type ApprovalResolvedPort = (view: ApprovalView, outcome: ApprovalOutcome, detail: string) => void;
export type ApprovalProgressPort = (view: ApprovalView, done: number, total: number) => void;
