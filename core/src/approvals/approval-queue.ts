import type { ApprovalDecision, ApprovalOutcome, ApprovalRequest, ApprovalUserDecision, ApprovalView } from '../contracts/approval.ts';

export type ApprovalEventSink = {
  append(type: string, data: Record<string, unknown>, turnId?: string): unknown;
};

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
    this.timeoutMs = options.timeoutMs ?? 10 * 60_000;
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
    return (this.#streams.get(chatId) ?? 0) > 0 || this.#now() - (this.#polled.get(chatId) ?? 0) < 45_000;
  }

  isTrusted(turnId: string): boolean {
    return this.#trusted.has(turnId);
  }

  request(chatId: string, turnId: string, request: ApprovalRequest): Promise<{ view: ApprovalView; decision: ApprovalDecision }> {
    const autoApply = request.alwaysAsk !== true && (request.auto === true || this.#trusted.has(turnId));
    const approvalView: ApprovalView = { ...request, auto: autoApply, id: this.#createId(), chatId, turnId, createdAt: this.#now() };
    if (!autoApply) delete approvalView.graceMs;
    const entry: ApprovalQueueEntry = { view: approvalView, phase: autoApply ? 'grace' : 'waiting', abort: new AbortController() };
    this.#entries.set(approvalView.id, entry);

    if (autoApply) {
      this.#emit(approvalView, 'approval.request', approvalView as unknown as Record<string, unknown>);
      const gracePeriodMs = Math.max(0, request.graceMs ?? 0);
      return new Promise((resolve) => {
        entry.resolve = (decision) => resolve({ view: approvalView, decision });
        if (gracePeriodMs === 0) return this.#start(approvalView.id, { decision: 'apply', reason: 'auto' });
        entry.timer = setTimeout(() => this.#start(approvalView.id, { decision: 'apply', reason: 'auto' }), gracePeriodMs);
      });
    }

    if (this.requireUi && !this.hasUi(chatId)) {
      // Nobody can see a card: do not hang for ten minutes.
      this.#entries.delete(approvalView.id);
      this.#emit(approvalView, 'notice', {
        message: 'A change needs your approval, but no Logseq AI panel that can show approval cards is open on this chat (update or reload the plugin). Nothing was changed.',
      });
      return Promise.resolve({ view: approvalView, decision: { decision: 'reject', reason: 'no-panel' } });
    }
    return new Promise((resolve) => {
      entry.resolve = (decision) => resolve({ view: approvalView, decision });
      entry.timer = setTimeout(() => this.#settle(approvalView.id, { decision: 'reject', reason: 'timeout' }), this.timeoutMs);
      this.#emit(approvalView, 'approval.request', approvalView as unknown as Record<string, unknown>);
    });
  }

  /** Apply all covers only the rest of this turn. Abort works during grace or application. */
  decide(id: string, decision: ApprovalUserDecision, note?: string, accepted?: readonly string[]): boolean {
    const entry = this.#entries.get(id);
    if (!entry) return false;
    const body = entry.view.body;
    if (body.kind === 'banned') {
      // One review answer never covers text the user has not seen.
      if (entry.phase !== 'waiting') return false;
      if (decision === 'abort') return this.#settle(id, { decision: 'reject', reason: 'aborted' });
      if (decision === 'reject') return this.#settle(id, { decision: 'reject', reason: 'user' });
      if (decision !== 'apply') return false;
      const known = new Set(body.items.map((item) => item.id));
      return this.#start(id, { decision: 'apply', reason: 'user', accepted: [...new Set(accepted ?? [])].filter((itemId) => known.has(itemId)) });
    }
    if (decision === 'abort') {
      if (entry.phase === 'grace') return this.#settle(id, { decision: 'reject', reason: 'aborted' });
      if (entry.phase === 'applying') {
        entry.abort.abort();
        return true;
      }
      return false;
    }
    if (entry.phase !== 'waiting') return false;
    if (decision === 'apply-all' && entry.view.alwaysAsk !== true) this.#trusted.set(entry.view.turnId, entry.view.chatId);
    if (decision === 'reject') return this.#settle(id, { decision: 'reject', reason: 'user', ...(note ? { note: note.slice(0, 2000) } : {}) });
    return this.#start(id, { decision: 'apply', reason: 'user' });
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
    return [...this.#entries.values()].filter((entry) => entry.view.chatId === chatId && entry.phase === 'waiting').map((entry) => entry.view);
  }

  /** Progress of an accepted batch (for example, "7 of 25"). */
  progress(view: { id: string; chatId: string; turnId: string }, completed: number, total: number): void {
    this.#emit(view, 'approval.progress', { id: view.id, done: completed, total });
  }

  /** How an accepted card ended (called by the write tool after it knows). */
  resolved(view: { id: string; chatId: string; turnId: string }, outcome: ApprovalOutcome, detail: string): void {
    this.#entries.delete(view.id);
    this.#emit(view, 'approval.resolved', { id: view.id, outcome, detail });
  }

  #emit(view: { chatId: string; turnId: string }, type: string, data: Record<string, unknown>): void {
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
    this.#emit(entry.view, 'approval.applying', { id });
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
