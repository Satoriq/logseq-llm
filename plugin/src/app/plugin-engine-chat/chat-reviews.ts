import type {
  ApprovalDecision,
  ApprovalOutcome,
  ApprovalRequest,
  ApprovalResponse,
  ApprovalUserDecision,
  ApprovalView,
} from '../../../../core/src/contracts/approval.ts';
import { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import { isEngineChatId } from '../../engine/chat-store/index.ts';
import type { EngineChatEvents } from './chat-events.ts';
import type { ActiveTurn } from './types.ts';

type PendingReview = { view: ApprovalView; resolve: (response: ApprovalResponse) => void; isSettled: boolean };

type EngineChatReviewsOptions = {
  events: EngineChatEvents;
  activeTurn: (chatId: string) => ActiveTurn | undefined;
  createId: () => string;
  now: () => number;
};

/** The change cards browser-local turns are waiting on. */
export class EngineChatReviews {
  readonly #options: EngineChatReviewsOptions;
  readonly #pending = new Map<string, PendingReview>();

  constructor(options: EngineChatReviewsOptions) {
    this.#options = options;
  }

  /** Converts the native review request into the exact card record the panel already renders. */
  request(chatId: string, turnId: string, request: ApprovalRequest): Promise<ApprovalResponse> {
    const view: ApprovalView = {
      ...request,
      warnings: [...request.warnings],
      id: this.#newId(),
      chatId,
      turnId,
      createdAt: this.#options.now(),
    };

    // A card must have a selected, still-running native chat to own it. This
    // also fails closed if close/delete won the race with a tool result.
    if (!this.#runningTurn(view)) {
      return Promise.resolve({ view, decision: { decision: 'reject', reason: 'cancelled' } });
    }

    return new Promise<ApprovalResponse>((resolve) => {
      this.#pending.set(view.id, { view, resolve, isSettled: false });
      this.#options.events.emit(chatId, turnId, { type: BRIDGE_EVENT.approvalRequest, data: view });
    });
  }

  /** False when the card is gone, already answered, or belongs to a turn that has ended. */
  settle(approvalId: string, decision: ApprovalUserDecision, accepted: readonly string[] | undefined): boolean {
    const pending = this.#pending.get(approvalId);
    if (!pending || pending.isSettled || decision === 'apply-all') return false;

    const turn = this.#runningTurn(pending.view);
    if (!turn) return false;

    pending.isSettled = true;

    if (decision !== 'apply') {
      const reason = decision === 'abort' ? 'aborted' : 'user';
      pending.resolve({ view: pending.view, decision: { decision: 'reject', reason } });
      return true;
    }

    this.#options.events.emit(turn.chatId, turn.turnId, {
      type: BRIDGE_EVENT.approvalApplying,
      data: { id: pending.view.id },
    });
    pending.resolve({
      view: pending.view,
      decision: {
        decision: 'apply',
        ...(accepted === undefined ? {} : { accepted: [...accepted] }),
        reason: 'user',
        signal: turn.controller.signal,
      },
    });
    return true;
  }

  /** Rejects every open card of a chat; false when there was none. */
  rejectAll(chatId: string, reason: Extract<ApprovalDecision['reason'], 'aborted' | 'cancelled'>): boolean {
    const open = [...this.#pending.values()].filter(({ view, isSettled }) => view.chatId === chatId && !isSettled);

    for (const pending of open) {
      pending.isSettled = true;
      pending.resolve({ view: pending.view, decision: { decision: 'reject', reason } });
    }

    return open.length > 0;
  }

  resolved(view: ApprovalView, outcome: ApprovalOutcome, detail: string): void {
    if (this.#pending.get(view.id)?.view === view) this.#pending.delete(view.id);

    this.#options.events.emit(view.chatId, view.turnId, {
      type: BRIDGE_EVENT.approvalResolved,
      data: { id: view.id, outcome, detail },
    });
  }

  #newId(): string {
    const id = this.#options.createId();
    if (!isEngineChatId(id)) throw new Error('Plugin engine approval id must be a UUID');
    if (this.#pending.has(id)) throw new Error('Plugin engine approval id must be unique while a card is pending');

    return id;
  }

  /** The turn a card belongs to, while it still runs. */
  #runningTurn({ chatId, turnId }: ApprovalView): ActiveTurn | undefined {
    const turn = this.#options.activeTurn(chatId);
    return turn?.turnId === turnId && !turn.controller.signal.aborted ? turn : undefined;
  }
}
