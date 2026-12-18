/** The stateful queue now lives in browser-safe core; this name preserves Bridge callers. */
export { ApprovalQueue as Approvals } from '../../../../core/src/approvals/approval-queue.ts';
export type {
  ApprovalRequest,
  ApprovalView,
  BannedReviewItem,
  Decision,
  Outcome,
  PreviewBody,
  UserDecision,
} from './types.ts';
