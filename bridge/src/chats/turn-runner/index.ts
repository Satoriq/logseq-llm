import { randomUUID } from 'node:crypto';
import type { AuditLog } from '../../observability/audit-log/index.ts';
import { EventLog } from '../chat-event-log/index.ts';
import { requestLabel } from '../turn-request-formatting/index.ts';
import { log } from '../../observability/bridge-logger/index.ts';
import { TurnTraceRecorder, traceErrorCode } from '../../observability/turn-traces/index.ts';
import type { TraceLog } from '../../observability/turn-traces/index.ts';
import type { CompactResult, Effort, Provider, ProviderEvent, TurnMode } from '../../providers/provider-types.ts';
import { removeRunArtifactsForTurns } from '../../runtime/turn-artifacts.ts';
import type { NoteContext, NoteSources } from '../../rag/note-sources.ts';
import { audience, transcriptFor } from '../chat-store/index.ts';
import { MAX_QUEUED_TURNS } from '../chat-store/index.ts';
import type { ChatOptions, ChatStore, QueuedTurn } from '../chat-store/index.ts';
import type { ActiveTurn, ApiWatchdog, PreparedTurn, QueuedDone, StartedTurn, StartTurnInput, TurnRunnerOptions } from './types.ts';

export type { StartedTurn, StartTurnInput } from './types.ts';

/** API-key turns warn for this long before their configurable safety deadline. */
const API_TIMEOUT_WARNING_MS = 30 * 60_000;
/** Used only if reading the persisted setting fails. */
const DEFAULT_API_TIMEOUT_MS = 60 * 60_000;

export class TurnError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Events that make up the visible work receipt. Prose is already in the message transcript. */
const DURABLE_ACTIVITY_TYPES = new Set([
  'turn.start',
  'turn.end',
  'tool.start',
  'tool.end',
  'approval.request',
  'approval.applying',
  'approval.progress',
  'approval.resolved',
  'turn.timeout.warning',
  'turn.timeout.continued',
  'rag.context',
  'turn.trace',
  'notice',
  'error',
]);

/**
 * Runs one turn at a time per chat: stores the user message, calls the provider,
 * streams its output into the chat's event log and stores the assistant reply.
 */
export class TurnRunner {
  readonly epoch: string;
  #store: ChatStore;
  #providers: Map<string, Provider>;
  #audit: AuditLog;
  #logs = new Map<string, EventLog>();
  #active = new Map<string, ActiveTurn>();
  /** Serializes enqueue/dequeue storage changes per chat, so no request can jump or overwrite one. */
  #queueLocks = new Map<string, Promise<void>>();
  #deleting = new Set<string>();
  /** The @ai worker may await a request that was initially queued. */
  #queuedDone = new Map<string, QueuedDone>();
  #onSettled: ((chatId: string) => void) | undefined;
  #runDir: string | undefined;
  #apiTimeoutMs: () => Promise<number>;
  #notes: Pick<NoteSources, 'render'> | undefined;
  #review: TurnRunnerOptions['review'];
  #traces: TraceLog | undefined;
  /** Active traces receive events from the shared per-chat event log. */
  #traceRecorders = new Map<string, TurnTraceRecorder>();

  constructor(options: TurnRunnerOptions) {
    this.#store = options.store;
    this.#providers = new Map(options.providers.map((provider) => [provider.id, provider]));
    this.#audit = options.audit;
    this.epoch = options.epoch;
    this.#onSettled = options.onSettled;
    this.#runDir = options.runDir;
    this.#apiTimeoutMs = options.apiTimeoutMs ?? (async () => DEFAULT_API_TIMEOUT_MS);
    this.#notes = options.notes;
    this.#review = options.review;
    this.#traces = options.traces;
  }

  /** Called when a turn is cancelled or ends (e.g. to reject approvals still waiting). */
  set onSettled(handler: ((chatId: string) => void) | undefined) {
    this.#onSettled = handler;
  }

  providers(): Provider[] {
    return [...this.#providers.values()];
  }

  eventLog(chatId: string): EventLog {
    let eventLog = this.#logs.get(chatId);
    if (!eventLog) {
      eventLog = new EventLog(this.epoch);
      // EventLog is intentionally in-memory for low-latency reconnects. Keep only the visible
      // receipt alongside the chat too, so closing Logseq does not erase what the agent did.
      eventLog.subscribe((event) => {
        if (event.turnId) this.#traceRecorders.get(event.turnId)?.observe(event);
        if (!DURABLE_ACTIVITY_TYPES.has(event.type)) return;
        void this.#store.appendActivity(chatId, event).catch(() => {
          // A failed receipt must not interrupt a reply or make a provider retry its tool call.
          log.error('could not store chat activity');
        });
      });
      this.#logs.set(chatId, eventLog);
    }
    return eventLog;
  }

  isBusy(chatId: string): boolean {
    return this.#active.has(chatId);
  }

  #provider(id: string): Provider {
    const provider = this.#providers.get(id);
    if (!provider) throw new TurnError(400, `unknown provider "${id}"`);
    return provider;
  }

  /** What a provider can't see of this chat. `ask` is true if some of that is new since you last decided. */
  async shareState(chatId: string, providerId: string): Promise<{ ask: boolean; unseen: number; local: boolean }> {
    const provider = this.#provider(providerId);
    const chat = await this.#store.get(chatId);
    const share = chat?.shares?.[provider.id];
    const chatMessages = await this.#store.messages(chatId);
    const visibleMessages = new Set(transcriptFor(chatMessages, provider, share?.upTo));
    const hiddenMessages = chatMessages.filter((message) => !visibleMessages.has(message));
    const audienceForMessage = audience(chatMessages);
    return {
      ask: chatMessages.slice(share?.asked ?? 0).some((message) => !visibleMessages.has(message)),
      unseen: hiddenMessages.length,
      local: hiddenMessages.some((message) => audienceForMessage(message).locality !== 'cloud'),
    };
  }

  /** Your answer. Yes covers everything said so far; what comes later needs its own answer. */
  async share(chatId: string, providerId: string, shareApproved: boolean): Promise<void> {
    const provider = this.#provider(providerId);
    if (this.#active.has(chatId)) throw new TurnError(409, 'a turn is running in this chat');
    const chat = await this.#store.get(chatId);
    if (!chat) throw new TurnError(404, 'chat not found');
    const messageCount = (await this.#store.messages(chatId)).length;
    const upTo = shareApproved ? messageCount : (chat.shares?.[provider.id]?.upTo ?? 0);
    await this.#store.update(chatId, { shares: { ...chat.shares, [provider.id]: { asked: messageCount, upTo } } });
    await this.#audit.record({ kind: 'consent', chatId, provider: provider.id, outcome: shareApproved ? `shared ${messageCount} messages` : 'not shared' });
    if (shareApproved) await provider.onShared?.(chatId);
  }

  async start(chatId: string, input: StartTurnInput): Promise<StartedTurn> {
    return this.#queueLock(chatId, () => this.#start(chatId, input));
  }

  async #start(chatId: string, input: StartTurnInput): Promise<StartedTurn> {
    const chat = await this.#store.get(chatId);
    if (!chat) throw new TurnError(404, 'chat not found');
    const prepared = await this.#prepare(input);
    // A persisted item still goes first in the tiny gap after a turn settles and before the
    // drain starts it. This also covers a bridge that has just resumed a durable queue.
    if (this.#active.has(chatId) || (chat.queue?.length ?? 0) > 0) {
      const queue = chat.queue ?? [];
      if (queue.length >= MAX_QUEUED_TURNS) throw new TurnError(409, `this chat already has ${MAX_QUEUED_TURNS} queued requests`);
      const queuedTurn: QueuedTurn = {
        id: randomUUID(),
        queuedAt: Date.now(),
        text: input.text,
        ...(input.attachments && input.attachments.length > 0 ? { attachments: input.attachments.map((attachment) => ({ ...attachment })) } : {}),
        providerId: input.providerId,
        ...(input.model ? { model: input.model } : {}),
        effort: input.effort,
        contextUuids: [...input.contextUuids],
        ...(input.contextItems ? { contextItems: input.contextItems.map((item) => ({ ...item })) } : {}),
        ...(input.web === true ? { web: true } : {}),
        ...(input.options ? { options: { ...input.options } } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
        ...(input.display ? { display: input.display } : {}),
      };
      const position = queue.length + 1;
      await this.#store.update(chatId, { queue: [...queue, queuedTurn] });
      const queuedCompletion = this.#deferred(queuedTurn.id);
      this.eventLog(chatId).append(
        'turn.queued',
        { id: queuedTurn.id, position, text: requestLabel(queuedTurn), queuedAt: queuedTurn.queuedAt, provider: prepared.provider.id, model: prepared.modelId },
        queuedTurn.id,
      );
      if (!this.#active.has(chatId)) void this.#drain(chatId);
      return { turnId: queuedTurn.id, done: queuedCompletion.done, queued: true, queuePosition: position };
    }
    return this.#startNow(chatId, input, prepared, randomUUID());
  }

  async #prepare(input: StartTurnInput): Promise<PreparedTurn> {
    const provider = this.#provider(input.providerId);
    const availableModels = await provider.models();
    const selectedModel = availableModels.find((model) => model.id === (input.model ?? availableModels[0]?.id));
    if (!selectedModel) throw new TurnError(400, `unknown model "${input.model ?? ''}" for provider "${provider.id}"`);
    const webSearchEnabled = input.web === true;
    if (webSearchEnabled && !provider.webSearch) throw new TurnError(400, `web search isn't available for ${provider.label}`);
    if (!selectedModel.efforts.includes(input.effort)) {
      throw new TurnError(400, `effort "${input.effort}" is not supported by ${selectedModel.id}`);
    }
    const chatOptions = input.options ?? {};
    if (chatOptions.fallback !== undefined && !availableModels.some((model) => model.id === chatOptions.fallback)) {
      throw new TurnError(400, `unknown backup model "${chatOptions.fallback}" for provider "${provider.id}"`);
    }
    if (input.attachments?.some((attachment) => attachment.type === 'image') && provider.imageInput !== true) {
      throw new TurnError(400, `${provider.label} cannot receive image attachments. Choose Codex, Ollama, or a vision-capable API model.`);
    }
    return { provider, modelId: selectedModel.id, web: webSearchEnabled, options: chatOptions };
  }

  async #startNow(chatId: string, input: StartTurnInput, prepared: PreparedTurn, turnId: string): Promise<StartedTurn> {
    if (this.#active.has(chatId)) throw new TurnError(409, 'a turn is already running in this chat');
    const { provider, modelId, web, options } = prepared;
    const controller = new AbortController();
    const activeTurn: ActiveTurn = { turnId, controller, startedAt: Date.now() };
    this.#active.set(chatId, activeTurn);
    const trace = new TurnTraceRecorder({
      chatId,
      turnId,
      provider: provider.id,
      model: modelId,
      locality: provider.locality,
      effort: input.effort,
      startedAt: activeTurn.startedAt,
    });
    this.#traceRecorders.set(turnId, trace);
    const eventLog = this.eventLog(chatId);
    let ragContext: NoteContext | undefined;
    // The panel's note index found these (ids only). The Bridge keeps no index:
    // it re-reads each block through this model's privacy view, and the
    // banned-words review below still applies.
    if (input.retrieved !== undefined && input.retrieved.length > 0 && this.#notes) {
      trace.start({ id: 'retrieval', kind: 'retrieval', operation: 'render_selected' });
      try {
        ragContext = await this.#notes.render(input.retrieved, provider.locality, controller.signal);
        trace.end('retrieval', { counts: { sources: ragContext.sources.length } });
      } catch (error) {
        // Found notes are an enhancement: a failed read must never reject the user's turn.
        ragContext = undefined;
        trace.end('retrieval', { status: controller.signal.aborted ? 'cancelled' : 'error', error: controller.signal.aborted ? 'cancelled' : traceErrorCode(error) });
      }
    }
    let stoppedAtReview = false;
    if (ragContext && ragContext.text !== '' && this.#review) {
      const reviewed = await this.#review.reviewText(ragContext.text, { chatId, turnId, what: 'notes found for your question', sourceUuids: ragContext.sentUuidsBySource });
      if (reviewed.aborted) stoppedAtReview = true;
      else ragContext = { ...ragContext, text: reviewed.text };
    }
    // Abort has already stopped the turn; no retrieved note goes anywhere.
    if (stoppedAtReview) ragContext = undefined;

    try {
      await this.#store.append(chatId, {
        role: 'user',
        parts: [...(input.text === '' ? [] : [{ type: 'text' as const, text: input.text }]), ...(input.attachments ?? [])],
        meta: {
          turnId,
          provider: provider.id,
          locality: provider.locality,
          contextUuids: input.contextUuids,
          ...(input.contextItems ? { contextItems: input.contextItems.map((item) => ({ ...item })) } : {}),
          ...(ragContext && ragContext.sources.length > 0 ? { ragSources: ragContext.sources } : {}),
          ...(web ? { web: true } : {}),
          ...(input.mode ? { mode: input.mode } : {}),
          ...(input.display ? { display: input.display } : {}),
        },
      });
      await this.#store.update(chatId, { provider: provider.id, model: modelId, effort: input.effort, options: { ...options, web } });
    } catch (error) {
      this.#active.delete(chatId);
      await this.#traces?.record(trace.finish('error'));
      this.#traceRecorders.delete(turnId);
      throw error;
    }

    eventLog.append('turn.start', { provider: provider.id, model: modelId, effort: input.effort, locality: provider.locality, web }, turnId);
    if (ragContext && ragContext.sources.length > 0) {
      eventLog.append('rag.context', { state: 'ready', sources: ragContext.sources, sourceCount: ragContext.sources.length, partial: false }, turnId);
      if (ragContext.sentUuids.length > 0) {
        await this.#audit.record({ kind: 'tool', chatId, turnId, tool: 'rag_context', locality: provider.locality, sentUuids: ragContext.sentUuids });
      }
    }
    await this.#audit.record({
      kind: 'turn.start',
      chatId,
      turnId,
      provider: provider.id,
      model: modelId,
      effort: input.effort,
      locality: provider.locality,
      sentUuids: [],
      ...(web ? { web: true } : {}),
    });

    if (provider.api === true) void this.#armApiWatchdog(chatId, activeTurn, eventLog, activeTurn.startedAt);
    const turnCompleted = this.#run(chatId, turnId, provider, modelId, input.effort, web, input.mode, options, ragContext?.text, activeTurn, eventLog);
    const currentActiveTurn = this.#active.get(chatId);
    if (currentActiveTurn) currentActiveTurn.done = turnCompleted;
    return { turnId, done: turnCompleted, queued: false, queuePosition: 0 };
  }

  async #armApiWatchdog(chatId: string, active: ActiveTurn, events: EventLog, startedAt: number): Promise<void> {
    let timeoutMs = DEFAULT_API_TIMEOUT_MS;
    try {
      const configured = await this.#apiTimeoutMs();
      if (Number.isFinite(configured) && configured > 0) timeoutMs = configured;
    } catch {
      // A settings read must never stop an otherwise valid API turn. The default stays safe.
      log.warn('could not read API timeout; using default');
    }
    // The turn might have been cancelled while its persisted setting was read.
    if (this.#active.get(chatId) !== active || active.controller.signal.aborted) return;
    const deadlineAt = startedAt + timeoutMs;
    const watchdog: ApiWatchdog = {
      startedAt,
      deadlineAt,
      warningTimer: setTimeout(() => {
        if (this.#active.get(chatId) !== active || watchdog.continued || watchdog.timedOut) return;
        watchdog.warned = true;
        events.append(
          'turn.timeout.warning',
          { elapsedMs: Math.max(0, Date.now() - watchdog.startedAt), remainingMs: Math.max(0, watchdog.deadlineAt - Date.now()), timeoutMs },
          active.turnId,
        );
      }, Math.max(0, deadlineAt - Date.now() - API_TIMEOUT_WARNING_MS)),
      deadlineTimer: setTimeout(() => {
        if (this.#active.get(chatId) !== active || watchdog.continued || watchdog.timedOut) return;
        watchdog.timedOut = true;
        events.append('notice', { message: 'This API reply reached its safety time limit and was stopped to prevent an accidental loop.' }, active.turnId);
        active.controller.abort();
      }, Math.max(0, deadlineAt - Date.now())),
      warned: false,
      continued: false,
      timedOut: false,
    };
    active.watchdog = watchdog;
  }

  #clearApiWatchdog(active: ActiveTurn): void {
    if (!active.watchdog) return;
    clearTimeout(active.watchdog.warningTimer);
    clearTimeout(active.watchdog.deadlineTimer);
  }

  /** Current warning state for a reconnecting panel. The event log alone cannot cover a late join. */
  timeoutWarning(chatId: string): { turnId: string; elapsedMs: number; remainingMs: number; timeoutMs: number } | undefined {
    const active = this.#active.get(chatId);
    const watchdog = active?.watchdog;
    if (!active || !watchdog || !watchdog.warned || watchdog.continued || watchdog.timedOut) return undefined;
    return {
      turnId: active.turnId,
      elapsedMs: Math.max(0, Date.now() - watchdog.startedAt),
      remainingMs: Math.max(0, watchdog.deadlineAt - Date.now()),
      timeoutMs: Math.max(0, watchdog.deadlineAt - watchdog.startedAt),
    };
  }

  #deferred(turnId: string): QueuedDone {
    const existingCompletion = this.#queuedDone.get(turnId);
    if (existingCompletion) return existingCompletion;
    let resolve: () => void = () => undefined;
    const completion = new Promise<void>((complete) => {
      resolve = complete;
    });
    const queuedCompletion = { resolve, done: completion };
    this.#queuedDone.set(turnId, queuedCompletion);
    return queuedCompletion;
  }

  #finishQueued(turnId: string): void {
    const deferred = this.#queuedDone.get(turnId);
    if (!deferred) return;
    this.#queuedDone.delete(turnId);
    deferred.resolve();
  }

  async #queueLock<T>(chatId: string, work: () => Promise<T>): Promise<T> {
    const previousLock = this.#queueLocks.get(chatId) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const lockMarker = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.#queueLocks.set(chatId, lockMarker);
    await previousLock;
    try {
      return await work();
    } finally {
      release();
      if (this.#queueLocks.get(chatId) === lockMarker) this.#queueLocks.delete(chatId);
    }
  }

  /** Starts the next stored request, if any. Exactly one request runs in each chat. */
  async #drain(chatId: string): Promise<void> {
    await this.#queueLock(chatId, () => this.#drainNow(chatId));
  }

  async #drainNow(chatId: string): Promise<void> {
    if (this.#active.has(chatId) || this.#deleting.has(chatId)) return;
    while (!this.#active.has(chatId) && !this.#deleting.has(chatId)) {
      const chatMetadata = await this.#store.get(chatId);
      const queuedTurn = chatMetadata?.queue?.[0];
      if (!chatMetadata || !queuedTurn) return;
      await this.#store.update(chatId, { queue: (chatMetadata.queue ?? []).slice(1) });
      const eventLog = this.eventLog(chatId);
      eventLog.append('turn.dequeued', { id: queuedTurn.id }, queuedTurn.id);
      try {
        const input: StartTurnInput = {
          text: queuedTurn.text,
          ...(queuedTurn.attachments ? { attachments: queuedTurn.attachments } : {}),
          providerId: queuedTurn.providerId,
          ...(queuedTurn.model ? { model: queuedTurn.model } : {}),
          effort: queuedTurn.effort as Effort,
          contextUuids: queuedTurn.contextUuids,
          ...(queuedTurn.contextItems ? { contextItems: queuedTurn.contextItems } : {}),
          ...(queuedTurn.web ? { web: true } : {}),
          ...(queuedTurn.options ? { options: queuedTurn.options } : {}),
          ...(queuedTurn.mode ? { mode: queuedTurn.mode } : {}),
          ...(queuedTurn.display ? { display: queuedTurn.display } : {}),
        };
        await this.#startNow(chatId, input, await this.#prepare(input), queuedTurn.id);
        return;
      } catch (error) {
        // A saved request can become invalid after an upgrade or model removal. Drop only that
        // one and continue with the rest, rather than letting the whole queue get stuck.
        eventLog.append('turn.queue.failed', { id: queuedTurn.id, message: (error as Error).message }, queuedTurn.id);
        this.#finishQueued(queuedTurn.id);
      }
    }
  }

  /** Resume durable queues after the bridge has started listening. */
  async resumeQueues(): Promise<void> {
    const chats = await this.#store.list();
    await Promise.all(chats.filter((chat) => (chat.queue?.length ?? 0) > 0).map((chat) => this.#drain(chat.id)));
  }

  /**
   * Compresses a chat's context in the provider's own session (only Claude keeps one). It takes
   * the chat's one active slot like a reply does: a message sent meanwhile queues behind it, and
   * Stop cancels it. The chat gets a notice with the sizes before and after.
   */
  async compact(chatId: string, providerId: string, model: string): Promise<CompactResult> {
    const provider = this.#provider(providerId);
    if (!provider.compact) throw new TurnError(400, `${provider.label} can't compress its context: it gets the chat again each turn`);
    if (!(await provider.models()).some((candidate) => candidate.id === model)) throw new TurnError(400, `unknown model "${model}" for provider "${provider.id}"`);
    const active = await this.#queueLock(chatId, async () => {
      const chat = await this.#store.get(chatId);
      if (!chat) throw new TurnError(404, 'chat not found');
      if (this.#active.has(chatId) || (chat.queue?.length ?? 0) > 0) throw new TurnError(409, 'a reply is still running in this chat');
      const activeTurn: ActiveTurn = { turnId: randomUUID(), controller: new AbortController(), startedAt: Date.now() };
      this.#active.set(chatId, activeTurn);
      return activeTurn;
    });
    const events = this.eventLog(chatId);
    try {
      const result = await provider.compact({ chatId, model, signal: active.controller.signal });
      const sizes = result.preTokens !== undefined && result.postTokens !== undefined ? `: about ${Math.round(result.preTokens / 100) / 10}k → ${Math.round(result.postTokens / 100) / 10}k tokens` : '';
      events.append('notice', { message: `${provider.label.replace(/ \(.*\)$/u, '')} compressed this chat's earlier context${sizes}.` });
      await this.#audit.record({ kind: 'compact', chatId, provider: provider.id, model, outcome: result.preTokens !== undefined && result.postTokens !== undefined ? `${result.preTokens} → ${result.postTokens} tokens` : 'done' });
      return result;
    } catch (error) {
      const cancelled = active.controller.signal.aborted;
      await this.#audit.record({ kind: 'compact', chatId, provider: provider.id, model, outcome: cancelled ? 'cancelled' : 'failed' });
      throw new TurnError(cancelled ? 409 : 502, cancelled ? 'compressing was stopped' : (error as Error).message);
    } finally {
      this.#active.delete(chatId);
      this.#onSettled?.(chatId);
      void this.#drain(chatId);
    }
  }

  cancel(chatId: string): boolean {
    const active = this.#active.get(chatId);
    if (!active) return false;
    active.controller.abort();
    this.#onSettled?.(chatId);
    return true;
  }

  /**
   * Turns off the API safety deadline for one currently-running reply. A turn id prevents an old
   * warning card from affecting a newer reply in the same chat.
   */
  continueWithoutTimeout(chatId: string, turnId: string): boolean {
    const active = this.#active.get(chatId);
    if (!active || active.turnId !== turnId || !active.watchdog || active.watchdog.timedOut) return false;
    if (!active.watchdog.continued) {
      clearTimeout(active.watchdog.warningTimer);
      clearTimeout(active.watchdog.deadlineTimer);
      active.watchdog.continued = true;
      this.eventLog(chatId).append('turn.timeout.continued', {}, turnId);
    }
    return true;
  }

  cancelAll(): void {
    for (const activeTurn of this.#active.values()) activeTurn.controller.abort();
  }

  running(): string[] {
    return [...this.#active.keys()];
  }

  /** Stops any reply first and waits for it, because a stopping reply still stores what it had. */
  async deleteChat(chatId: string): Promise<void> {
    await this.#queueLock(chatId, async () => {
      this.#deleting.add(chatId);
      try {
        const chat = await this.#store.get(chatId);
        if (!chat) return;
        const turnIds = new Set((chat.queue ?? []).map((item) => item.id));
        for (const item of chat.queue ?? []) this.#finishQueued(item.id);
        await this.#store.update(chatId, { queue: [] });
        const active = this.#active.get(chatId);
        if (active) {
          turnIds.add(active.turnId);
          active.controller.abort();
          await active.done;
        }
        for (const message of await this.#store.messages(chatId)) {
          if (message.meta?.turnId) turnIds.add(message.meta.turnId);
        }
        const remainingChats = (await this.#store.list()).filter((candidateChat) => candidateChat.id !== chatId);
        // Providers first: if that fails, the chat stays, so you can try again.
        for (const provider of this.#providers.values()) await provider.forget?.(remainingChats);
        if (this.#runDir) await removeRunArtifactsForTurns(this.#runDir, [...turnIds]);
        await this.#traces?.forget(chatId);
        await this.#store.remove(chatId);
        this.#logs.delete(chatId);
      } finally {
        this.#deleting.delete(chatId);
      }
    });
  }

  async #run(
    chatId: string,
    turnId: string,
    provider: Provider,
    modelId: string,
    effort: Effort,
    web: boolean,
    mode: TurnMode | undefined,
    options: ChatOptions,
    retrievalContext: string | undefined,
    active: ActiveTurn,
    events: EventLog,
  ): Promise<void> {
    const { controller } = active;
    let text = '';
    let stopReason = 'error';
    let usage: Record<string, number> | undefined;
    let fast = false;
    try {
      const chatMessages = await this.#store.messages(chatId);
      const chatMetadata = await this.#store.get(chatId);
      const messagesForProvider = transcriptFor(chatMessages, provider, chatMetadata?.shares?.[provider.id]?.upTo);
      const precedingMessage = chatMessages.at(-2);
      if (precedingMessage && !messagesForProvider.includes(precedingMessage)) {
        events.append('notice', { message: `${provider.label} can't see the earlier messages in this chat, because you didn't share them.` }, turnId);
      }
      const emit = (providerEvent: ProviderEvent): void => {
        if (controller.signal.aborted) return;
        if (providerEvent.type === 'text.delta') text += providerEvent.text;
        // Web searches are logged as having happened, never with the query.
        if (providerEvent.type === 'tool.start' && providerEvent.name === 'web_search') void this.#audit.record({ kind: 'tool', chatId, turnId, tool: 'web_search', locality: provider.locality });
        const { type, ...eventData } = providerEvent;
        events.append(type, eventData as Record<string, unknown>, turnId);
      };
      // Stopped before the model was called (e.g. Abort on a banned-words card): send nothing.
      if (controller.signal.aborted) {
        stopReason = 'cancelled';
        return;
      }
      const providerResult = await provider.runTurn({ chatId, turnId, messages: messagesForProvider, model: modelId, effort, web, ...(mode ? { mode } : {}), options, ...(retrievalContext ? { retrievalContext } : {}), signal: controller.signal, emit });
      stopReason = active.watchdog?.timedOut ? 'timeout' : controller.signal.aborted ? 'cancelled' : providerResult.stopReason;
      usage = providerResult.usage;
      fast = providerResult.fast === true;
      if (providerResult.stopReason === 'error' && !active.watchdog?.timedOut && !controller.signal.aborted) {
        events.append('error', { message: providerResult.error ?? 'provider error' }, turnId);
      }
    } catch (error) {
      stopReason = active.watchdog?.timedOut ? 'timeout' : controller.signal.aborted ? 'cancelled' : 'error';
      if (stopReason === 'error') {
        // The event still gives the user the provider's message and is discarded with the chat.
        // The durable bridge log intentionally keeps neither ids nor error text from a chat.
        log.error('turn failed', { provider: provider.id });
        events.append('error', { message: (error as Error).message }, turnId);
      }
    } finally {
      try {
        if (text !== '') {
          await this.#store.append(chatId, {
            role: 'assistant',
            parts: [{ type: 'text', text }],
            meta: { turnId, provider: provider.id, model: modelId, effort, locality: provider.locality, stopReason, ...(fast ? { fast: true } : {}) },
          });
        }
      } catch (error) {
        log.error('could not store assistant message', { provider: provider.id });
      }
      this.#clearApiWatchdog(active);
      this.#active.delete(chatId);
      this.#onSettled?.(chatId);
      const trace = this.#traceRecorders.get(turnId);
      if (trace) {
        const finishedTrace = trace.finish(stopReason);
        await this.#traces?.record(finishedTrace);
        // The panel gets only this content-free snapshot, never a prompt, note fragment or reply.
        events.append('turn.trace', { trace: finishedTrace }, turnId);
        this.#traceRecorders.delete(turnId);
      }
      events.append('turn.end', { stopReason, elapsedMs: Math.max(0, Date.now() - active.startedAt), ...(usage ? { usage } : {}), ...(fast ? { fast: true } : {}) }, turnId);
      await this.#audit.record({ kind: 'turn.end', chatId, turnId, provider: provider.id, model: modelId, outcome: stopReason });
      this.#finishQueued(turnId);
      void this.#drain(chatId);
    }
  }
}
