import { isLimitAction } from '../contracts/approval.ts';
import {
  BRIDGE_EVENT,
  type BridgeEventPayloads,
  type BridgeEventSink,
  type BridgeEventType,
} from '../contracts/bridge-events.ts';
import type {
  ApprovalDecision,
  ApprovalOutcome,
  ApprovalRequest,
  ApprovalUserDecision,
  ApprovalView,
} from '../contracts/approval.ts';
import { toMilliseconds } from '../shared/units.ts';

const DEFAULT_TIMEOUT_MS = toMilliseconds({ minutes: 10 });
/** A long-polling panel counts as open for this long after its last request. */
const PANEL_SEEN_MS = 45_000;
const MAX_NOTE_CHARS = 2_000;

export type ApprovalEventSink = BridgeEventSink;

export type ApprovalQueueEntry = {
  view: ApprovalView;
  phase: 'waiting' | 'grace' | 'applying';
  abort: AbortController;
  resolve?: (decision: ApprovalDecision) => void;
  timer?: ReturnType<typeof setTimeout>;
};

export type ApprovalQueueOptions = {
  events: (chatId: string) => ApprovalEventSink;
  timeoutMs?: number;
  requireUi?: boolean;
  /** Testable/runtime-provided secure identifier source; defaults to Web Crypto. */
  createId?: () => string;
  now?: () => number;
};

/** What the user added to their decision: a rejection note, or the banned-words items they accepted. */
export type ApprovalDecisionDetails = { note?: string | undefined; accepted?: readonly string[] | undefined };
type ApprovalCardDecision = { view: ApprovalView; decision: ApprovalDecision };

const NO_PANEL_NOTICE =
  'A change needs your approval, but no Logseq AI panel that can show approval cards is open on this chat (update or reload the plugin). Nothing was changed.';

function rejectionNote(note: string | undefined): { note?: string } {
  return note ? { note: note.slice(0, MAX_NOTE_CHARS) } : {};
}

function defaultCreateId(): string {
  const id = globalThis.crypto?.randomUUID?.();
  if (typeof id !== 'string') throw new Error('secure UUID generation is unavailable for approval cards');

  return id;
}

/**
 * Browser-safe approval state machine. It receives an event sink instead of
 * importing a Bridge event log, and is inactive until a runtime explicitly
 * constructs it. The Bridge's `Approvals` export is a compatibility alias.
 */
export class ApprovalQueue {
  readonly timeoutMs: number;
  readonly requireUi: boolean;
  #entries = new Map<string, ApprovalQueueEntry>();
  #events: ApprovalQueueOptions['events'];
  #createId: () => string;
  #now: () => number;
  /** Turns where the user clicked "Apply all". */
  #trusted = new Map<string, string>(); // turnId → chatId
  /** Panels that can show cards: open event streams and last long-poll time. */
  #streams = new Map<string, number>();
  #polled = new Map<string, number>();

  constructor(options: ApprovalQueueOptions) {
    this.#events = options.events;
    this.#createId = options.createId ?? defaultCreateId;
    this.#now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.requireUi = options.requireUi ?? true;
  }

  /** A card-capable panel opened an event stream for this chat. Returns its detach function. */
  uiAttach(chatId: string): () => void {
    this.#streams.set(chatId, (this.#streams.get(chatId) ?? 0) + 1);
    let detached = false;

    return () => {
      if (detached) return;

      detached = true;
      const activeStreamCount = (this.#streams.get(chatId) ?? 1) - 1;
      if (activeStreamCount <= 0) this.#streams.delete(chatId);
      else this.#streams.set(chatId, activeStreamCount);
    };
  }

  /** A card-capable panel long-polled this chat. */
  uiSeen(chatId: string): void {
    this.#polled.set(chatId, this.#now());
  }

  hasUi(chatId: string): boolean {
    return (this.#streams.get(chatId) ?? 0) > 0 || this.#now() - (this.#polled.get(chatId) ?? 0) < PANEL_SEEN_MS;
  }

  isTrusted(turnId: string): boolean {
    return this.#trusted.has(turnId);
  }

  request(chatId: string, turnId: string, request: ApprovalRequest): Promise<ApprovalCardDecision> {
    const autoApply = request.alwaysAsk !== true && (request.auto === true || this.#trusted.has(turnId));
    const view: ApprovalView = {
      ...request,
      auto: autoApply,
      id: this.#createId(),
      chatId,
      turnId,
      createdAt: this.#now(),
    };
    if (!autoApply) delete view.graceMs;
    if (!autoApply && this.requireUi && !this.hasUi(chatId)) return this.#rejectWithoutPanel(view);

    return new Promise((resolve) => {
      this.#entries.set(view.id, {
        view,
        phase: autoApply ? 'grace' : 'waiting',
        abort: new AbortController(),
        resolve: (decision) => resolve({ view, decision }),
      });
      if (autoApply) this.#applyAfterGrace(view, Math.max(0, request.graceMs ?? 0));
      else this.#waitForUser(view);
    });
  }

  #applyAfterGrace(view: ApprovalView, gracePeriodMs: number): void {
    this.#emit(view, BRIDGE_EVENT.approvalRequest, view);
    const apply = (): boolean => this.#start(view.id, { decision: 'apply', reason: 'auto' });
    if (gracePeriodMs === 0) apply();
    else this.#schedule(view.id, apply, gracePeriodMs);
  }

  #waitForUser(view: ApprovalView): void {
    const rejectOnTimeout = (): boolean => this.#settle(view.id, { decision: 'reject', reason: 'timeout' });
    this.#schedule(view.id, rejectOnTimeout, this.timeoutMs);
    this.#emit(view, BRIDGE_EVENT.approvalRequest, view);
  }

  #schedule(id: string, callback: () => void, delayMs: number): void {
    const entry = this.#entries.get(id);
    if (entry) entry.timer = setTimeout(callback, delayMs);
  }

  /** Nobody can see a card: do not hang for ten minutes. */
  #rejectWithoutPanel(view: ApprovalView): Promise<ApprovalCardDecision> {
    this.#emit(view, BRIDGE_EVENT.notice, { message: NO_PANEL_NOTICE });
    return Promise.resolve({ view, decision: { decision: 'reject', reason: 'no-panel' } });
  }

  /** Apply all covers only the rest of this turn. Abort works during grace or application. */
  decide(id: string, decision: ApprovalUserDecision, details: ApprovalDecisionDetails = {}): boolean {
    const entry = this.#entries.get(id);
    if (!entry) return false;

    const { body } = entry.view;

    if (body.kind === 'banned') {
      return this.#decideBannedWords(entry, decision, {
        items: body.items,
        accepted: details.accepted ?? [],
      });
    }

    return this.#decideAction(entry, decision, details);
  }

  #decideAction(entry: ApprovalQueueEntry, decision: ApprovalUserDecision, details: ApprovalDecisionDetails): boolean {
    const { id } = entry.view;
    if (decision === 'apply-all' && isLimitAction(entry.view.tool)) return false;
    if (decision === 'abort') return this.#abort(entry);
    if (entry.phase !== 'waiting') return false;

    if (decision === 'apply-all' && entry.view.alwaysAsk !== true) {
      this.#trusted.set(entry.view.turnId, entry.view.chatId);
    }

    if (decision === 'reject') {
      return this.#settle(id, { decision: 'reject', reason: 'user', ...rejectionNote(details.note) });
    }

    return this.#start(id, { decision: 'apply', reason: 'user' });
  }

  /** One review answer never covers text the user has not seen. */
  #decideBannedWords(
    entry: ApprovalQueueEntry,
    decision: ApprovalUserDecision,
    answer: { items: readonly { id: string }[]; accepted: readonly string[] },
  ): boolean {
    const { id } = entry.view;
    if (entry.phase !== 'waiting') return false;
    if (decision === 'abort') return this.#settle(id, { decision: 'reject', reason: 'aborted' });
    if (decision === 'reject') return this.#settle(id, { decision: 'reject', reason: 'user' });
    if (decision !== 'apply') return false;

    const known = new Set(answer.items.map((item) => item.id));
    return this.#start(id, {
      decision: 'apply',
      reason: 'user',
      accepted: [...new Set(answer.accepted)].filter((itemId) => known.has(itemId)),
    });
  }

  #abort(entry: ApprovalQueueEntry): boolean {
    if (entry.phase === 'grace') return this.#settle(entry.view.id, { decision: 'reject', reason: 'aborted' });
    if (entry.phase !== 'applying') return false;

    entry.abort.abort();
    return true;
  }

  /** Ends every open card in a chat and forgets Apply all for its turns. */
  rejectAll(chatId: string, reason: 'cancelled' | 'timeout'): void {
    for (const [id, entry] of this.#entries) {
      if (entry.view.chatId !== chatId) continue;
      if (entry.phase === 'applying') entry.abort.abort();
      else this.#settle(id, { decision: 'reject', reason });
    }

    for (const [turnId, trustedChatId] of this.#trusted) if (trustedChatId === chatId) this.#trusted.delete(turnId);
  }

  /** Ends Apply all for a turn with no natural end (for example, a connected app). */
  endTurn(turnId: string): void {
    this.#trusted.delete(turnId);
  }

  /** Cards still waiting for an explicit decision. */
  pending(chatId: string): ApprovalView[] {
    return [...this.#entries.values()]
      .filter((entry) => entry.view.chatId === chatId && entry.phase === 'waiting')
      .map((entry) => entry.view);
  }

  /** Progress of an accepted batch (for example, "7 of 25"). */
  progress(view: { id: string; chatId: string; turnId: string }, completed: number, total: number): void {
    this.#emit(view, BRIDGE_EVENT.approvalProgress, { id: view.id, done: completed, total });
  }

  /** How an accepted card ended (called by the write tool after it knows). */
  resolved(view: { id: string; chatId: string; turnId: string }, outcome: ApprovalOutcome, detail: string): void {
    this.#entries.delete(view.id);
    this.#emit(view, BRIDGE_EVENT.approvalResolved, { id: view.id, outcome, detail });
  }

  #emit<Type extends BridgeEventType>(
    view: { chatId: string; turnId: string },
    type: Type,
    data: BridgeEventPayloads[Type],
  ): void {
    this.#events(view.chatId).append(type, data, view.turnId);
  }

  /** Starts applying; the entry remains live so Abort still works. */
  #start(id: string, decision: ApprovalDecision): boolean {
    const entry = this.#entries.get(id);
    if (!entry || !entry.resolve) return false;

    clearTimeout(entry.timer);
    entry.phase = 'applying';
    const resolve = entry.resolve;
    delete entry.resolve;
    this.#emit(entry.view, BRIDGE_EVENT.approvalApplying, { id });
    resolve({ ...decision, signal: entry.abort.signal });
    return true;
  }

  /** Ends without applying. */
  #settle(id: string, decision: ApprovalDecision): boolean {
    const entry = this.#entries.get(id);
    if (!entry || !entry.resolve) return false;

    clearTimeout(entry.timer);
    this.#entries.delete(id);
    const resolve = entry.resolve;
    delete entry.resolve;
    resolve(decision);
    return true;
  }
}
