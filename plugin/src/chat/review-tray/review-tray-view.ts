import type { PendingApproval } from '../approval-cards/types.ts';
import { REVIEW_TRAY_TEXT, RISKY_TOOL } from './review-tray-constants.ts';

const STATE = REVIEW_TRAY_TEXT.state;

/**
 * The cards still waiting for you. Once a decision has been sent, its card stays in the chat as
 * the record, but listing it under "Needs review" would suggest a second place to act.
 */
export function waitingReviews(cards: readonly PendingApproval[]): PendingApproval[] {
  return cards.filter((card) => card.reviewable && card.state === 'waiting');
}

export function reviewStateLabel({ kind, state }: Pick<PendingApproval, 'kind' | 'state'>): string {
  if (state === 'applying') return kind === 'banned' ? STATE.sending : STATE.applying;

  switch (kind) {
    case 'limit':
    case 'consult':
      return STATE.question;
    case 'banned':
      return STATE.banned;
    case 'change':
      return STATE.review;
  }
}

export function isRiskyReview({ warnings, tool }: Pick<PendingApproval, 'warnings' | 'tool'>): boolean {
  return warnings.length > 0 || RISKY_TOOL.test(tool);
}

export function dockHeading(cards: readonly PendingApproval[]): string {
  return REVIEW_TRAY_TEXT.dockHead(
    cards.length,
    cards.every((card) => card.kind === 'banned'),
  );
}
