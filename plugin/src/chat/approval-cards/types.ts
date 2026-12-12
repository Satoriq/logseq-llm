import type { ApprovalView } from '../../contracts/plugin-contracts';
import type { BridgeClient } from '../../transport/bridge-client/index';

/** A presentation-only view of an unresolved approval. */
export type PendingApproval = {
  id: string;
  title: string;
  target: string;
  tool: string;
  warnings: readonly string[];
  /** An automatic change can still be applying, but does not need a review click. */
  reviewable: boolean;
  kind: 'change' | 'consult' | 'banned';
  state: 'waiting' | 'applying';
};

export type ChangeCardsOptions = {
  doc: Document;
  bridge: () => BridgeClient | null;
  onChange: () => void;
  applyAllHint?: string;
  /** Called after the unresolved-card list changes. */
  onPendingChange?: (cards: readonly PendingApproval[]) => void;
  /** Lets a host remove its finished receipts immediately instead of waiting for its retention timer. */
  dismissFinished?: boolean;
};

export type ApprovalCard = {
  view: ApprovalView;
  root: HTMLElement;
  top: HTMLElement;
  state: HTMLElement;
  status: HTMLElement;
  actions: HTMLElement;
  group: ApprovalGroup;
  outcome: string | null;
  pending: 'waiting' | 'applying';
  countdown?: ReturnType<typeof setInterval>;
};

export type ApprovalGroup = { root: HTMLElement; head: HTMLButtonElement; body: HTMLElement; cards: ApprovalCard[]; timer?: ReturnType<typeof setTimeout> };
