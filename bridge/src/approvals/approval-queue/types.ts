import type {
  ApprovalBannedReviewItem,
  ApprovalDecision,
  ApprovalOutcome,
  ApprovalPreviewBody,
  ApprovalRequest as SharedApprovalRequest,
  ApprovalUserDecision,
  ApprovalView as SharedApprovalView,
} from '../../../../core/src/contracts/approval.ts';

/** Backward-compatible Bridge names for the browser-safe shared card vocabulary. */
export type PreviewBody = ApprovalPreviewBody;
export type BannedReviewItem = ApprovalBannedReviewItem;
export type ApprovalRequest = SharedApprovalRequest;
export type ApprovalView = SharedApprovalView;
export type Decision = ApprovalDecision;
export type UserDecision = ApprovalUserDecision;
export type Outcome = ApprovalOutcome;
