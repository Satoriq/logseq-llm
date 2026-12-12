import type { BridgeEvent, ChatMeta, ChatState, InstructionsState, ProviderInfo, SettingsState, ShareState } from '../contracts/plugin-contracts.ts';
import type { BridgeClient, ConnState, SendInput } from '../transport/bridge-client/index.ts';
import { isEngineChatId } from '../engine/chat-store/index.ts';
import type { PluginEngineNativeReadOnlyRuntime } from '../engine/native-read-only-runtime/index.ts';
import type { PluginOllamaModel } from '../engine/ollama/index.ts';
import { pluginEnginePromptCharacterBudget } from '../engine/turn-runner/index.ts';
import type { ToolApprovalPort, ToolEventSink } from '../engine/tool-runner/index.ts';
import type { ContentReviewOptions } from '../engine/content-review/index.ts';
import type { ApprovalDecision, ApprovalRequest, ApprovalResponse, ApprovalView } from '../../../core/src/contracts/approval.ts';
import { MAX_USER_INSTRUCTION_CHARS } from '../../../core/src/prompts/user-instructions.ts';
import { MAX_SYSTEM_RULES_CHARS } from '../../../core/src/prompts/rule-overrides.ts';
import { PLUGIN_ENGINE_NATIVE_READ_ONLY_BASE_SYSTEM_PROMPT } from '../engine/native-system-prompt.ts';

/**
 * A distinct provider id prevents a browser-local model from colliding with
 * Bridge's real `ollama` provider in the unified picker.
 */
export const PLUGIN_ENGINE_CHAT_PROVIDER = 'native-huggingface';
// A coarse character budget for the turn runner and tool loop (4,096 tokens are
// reserved, the rest is ~3 characters per token, about 49k characters). The
// browser-local transport then fits the request exactly into the model's
// 1,536-token prompt limit with the model's own tokenizer, trimming note
// context, then old history, then long tool results.
export const PLUGIN_ENGINE_CHAT_CONTEXT_TOKENS = 20_480;

const EPOCH = 'plugin-engine-v1';
const NO_AUTO_APPROVE = { writes: false, edits: false, deletes: false } as const;

type Subscriber = {
  onEvent: (event: BridgeEvent) => void;
  onState: (connection: ConnState) => void;
};

type ActiveTurn = { turnId: string; controller: AbortController; model: string; effort: string; completed?: Promise<void> };
type PendingReview = { view: ApprovalView; resolve: (response: ApprovalResponse) => void; settled: boolean };
type NativeReviewHooks = Pick<ContentReviewOptions, 'request' | 'resolved' | 'cancel' | 'notice'> & ToolApprovalPort;

export type PluginEngineChatClientOptions = {
  /** Builds the host-bound runtime only when the Plugin-engine route is selected. */
  createRuntime: (events: (chatId: string) => ToolEventSink, review: NativeReviewHooks) => Promise<PluginEngineNativeReadOnlyRuntime>;
  /** Lists curated local browser models. Artifact fetch starts only on an explicit turn. */
  models: () => Promise<PluginOllamaModel[]>;
  contextTokens?: number;
  now?: () => number;
  /** Test seam; production requires a UUID suitable for the durable chat store. */
  createTurnId?: () => string;
  /** Test seam; production requires a UUID suitable for the existing card UI. */
  createApprovalId?: () => string;
  /** The app owns browser-local models; this exposes only status/restart controls to the panel. */
  nativeQwen?: {
    status: (model?: string) => 'not-prepared' | 'preparing' | 'ready';
    prepare: (model?: string) => Promise<void>;
    restart: (model?: string) => Promise<void>;
    /** Streams visible reply text for one turn's signal; returns the unsubscribe function. */
    streamTo?: (signal: AbortSignal, listener: (text: string) => void) => () => void;
    /** Attaches the question's images for one turn's signal (Qwen3.5); returns the detach function. */
    attachImages?: (signal: AbortSignal, images: readonly { mediaType: string; data: string }[]) => () => void;
    /** Whether this browser-local model reads images. */
    readsImages?: (model: string) => boolean;
  };
};

/** Shown when a browser-local reply stops at its token limit instead of finishing. */
export const PLUGIN_ENGINE_LENGTH_NOTICE = 'The reply reached the browser-local length limit and was cut off. Ask it to continue, or ask a narrower question.';

function nativeTurnId(): string {
  const id = globalThis.crypto?.randomUUID?.();
  if (!id || !isEngineChatId(id)) throw new Error('secure UUID generation is unavailable for Plugin engine turns');
  return id;
}

function safeFailure(error: unknown, aborted: boolean): string {
  if (aborted || (error instanceof Error && error.name === 'AbortError')) return 'The local Plugin engine request was stopped.';
  const message = error instanceof Error ? error.message : '';
  if (/WebGPU ran out of memory/iu.test(message)) return 'WebGPU ran out of memory. The local worker was reset; retry the request now.';
  if (/native WebGPU supports at most/iu.test(message)) return 'This request is too large for the browser GPU. Start a new chat or ask a narrower question.';
  // Model, host, and graph errors can include implementation detail. The
  // durable journal/audit record retains the safe boundary; the panel gets a
  // stable action instead of arbitrary error text.
  return 'The local Plugin engine request could not finish. Check the local model and try again.';
}

/**
 * In-process implementation of the panel contract for the DB-native plugin.
 * It never proxies a normal panel action through Bridge HTTP. Its append tool
 * is available only through the reviewed native runtime supplied by the host.
 */
export class PluginEngineChatClient {
  readonly mode = 'direct' as const;
  readonly #options: Required<Pick<PluginEngineChatClientOptions, 'contextTokens' | 'now' | 'createTurnId' | 'createApprovalId'>> & PluginEngineChatClientOptions;
  #runtime: PluginEngineNativeReadOnlyRuntime | null = null;
  #runtimePromise: Promise<PluginEngineNativeReadOnlyRuntime> | null = null;
  #subscribers = new Map<string, Set<Subscriber>>();
  #sequences = new Map<string, number>();
  #active = new Map<string, ActiveTurn>();
  #modelByChat = new Map<string, { model: string; effort: string }>();
  #reviews = new Map<string, PendingReview>();
  #privacyUpdating = false;

  constructor(options: PluginEngineChatClientOptions) {
    if (!options || typeof options.createRuntime !== 'function' || typeof options.models !== 'function') {
      throw new Error('Plugin engine chat client requires a runtime factory and local model catalog');
    }
    const contextTokens = options.contextTokens ?? PLUGIN_ENGINE_CHAT_CONTEXT_TOKENS;
    pluginEnginePromptCharacterBudget(contextTokens);
    this.#options = {
      ...options,
      contextTokens,
      now: options.now ?? Date.now,
      createTurnId: options.createTurnId ?? nativeTurnId,
      createApprovalId: options.createApprovalId ?? nativeTurnId,
    };
  }

  /** Lets the legacy panel consume this strictly limited adapter without changing its Bridge default. */
  asBridgeClient(): BridgeClient {
    return this as unknown as BridgeClient;
  }

  /** Explicit route preflight: policy/schema only, no chat and no model call. */
  async prepare(): Promise<void> {
    await this.#runtimeFor();
  }

  async health(): Promise<{ ok: boolean; version: string; scope: string }> {
    await this.#runtimeFor();
    return { ok: true, version: 'plugin-engine-beta', scope: 'plugin-engine' };
  }

  nativeQwenStatus(model?: string): 'unavailable' | 'not-prepared' | 'preparing' | 'ready' {
    return this.#options.nativeQwen?.status(model) ?? 'unavailable';
  }

  async restartNativeQwen(model?: string): Promise<void> {
    this.#assertNoActiveTurns('native Qwen');
    const nativeQwen = this.#options.nativeQwen;
    if (!nativeQwen) throw new Error('Native Qwen controls are unavailable.');
    await nativeQwen.restart(model);
  }

  async providers(): Promise<ProviderInfo[]> {
    await this.#runtimeFor();
    const models = await this.#options.models();
    // Images are offered for the provider; text-only models refuse them with a clear message.
    return [{ id: PLUGIN_ENGINE_CHAT_PROVIDER, label: 'Browser-local Hugging Face', locality: 'local', imageInput: this.#options.nativeQwen?.attachImages !== undefined, models: models.map((model) => ({ ...model, efforts: [...model.efforts] })) }];
  }

  async chats(): Promise<ChatMeta[]> {
    const runtime = await this.#runtimeFor();
    return (await runtime.chats.list()).map((chat) => this.#meta(chat));
  }

  async createChat(title: string): Promise<ChatMeta> {
    const runtime = await this.#runtimeFor();
    return this.#meta(await runtime.chats.create(title));
  }

  /** A Bridge chat continued with a local model, which may read all of it. Text only. */
  async importChat(title: string, imported: readonly { role: 'user' | 'assistant'; text: string }[]): Promise<ChatMeta> {
    const runtime = await this.#runtimeFor();
    const created = await runtime.chats.create(title);
    for (const message of imported) await runtime.chats.append(created.id, message.role, message.text);
    return this.#meta((await runtime.chats.read(created.id))?.meta ?? created);
  }

  async chat(id: string): Promise<ChatState> {
    const runtime = await this.#runtimeFor();
    const chat = await runtime.chats.read(id);
    if (!chat) throw new Error('Plugin engine chat not found');
    const selected = this.#modelByChat.get(id);
    const active = this.#active.get(id);
    const model = active?.model ?? selected?.model;
    const effort = active?.effort ?? selected?.effort;
    return {
      chat: {
        ...this.#meta(chat.meta),
        ...(model ? { provider: PLUGIN_ENGINE_CHAT_PROVIDER, model } : {}),
        ...(effort ? { effort } : {}),
      },
      messages: chat.messages.map((message) => ({
        id: message.id,
        role: message.role,
        ts: message.createdAt,
        parts: [{ type: 'text' as const, text: message.text }],
        ...(message.role === 'assistant' && model ? { meta: { provider: PLUGIN_ENGINE_CHAT_PROVIDER, model, ...(effort ? { effort } : {}) } } : {}),
      })),
      busy: active !== undefined,
      queue: [],
      lastSeq: this.#sequences.get(id) ?? 0,
      epoch: EPOCH,
    };
  }

  async send(id: string, input: SendInput): Promise<{ turnId: string; queued: boolean; queuePosition: number }> {
    if (!isEngineChatId(id)) throw new Error('invalid Plugin engine chat id');
    if (this.#privacyUpdating) throw new Error('Wait for the privacy policy change to finish before starting a local reply.');
    if (input.provider !== PLUGIN_ENGINE_CHAT_PROVIDER) throw new Error('This is a browser-local Hugging Face chat. Choose a browser-local model or start a Bridge chat.');
    const attachments = input.attachments ?? [];
    if (attachments.some((attachment) => attachment.type !== 'image')) throw new Error('Browser-local models accept images only, not files.');
    if (attachments.length > 2) throw new Error('Attach at most 2 images to a browser-local question.');
    if (attachments.length > 0 && (!this.#options.nativeQwen?.attachImages || this.#options.nativeQwen.readsImages?.(input.model) !== true)) throw new Error('This browser-local model reads text only. Choose Qwen3.5 0.8B or Qwen3.5 2B to ask about an image.');
    if (input.text.trim() === '') throw new Error('Plugin engine beta needs a message');
    if (this.#active.has(id)) throw new Error('Plugin engine beta runs one local turn per chat at a time');

    const runtime = await this.#runtimeFor();
    const model = (await this.#options.models()).find((candidate) => candidate.id === input.model);
    if (!model) throw new Error('The selected browser-local Hugging Face model is unavailable.');

    const turnId = this.#options.createTurnId();
    if (!isEngineChatId(turnId)) throw new Error('Plugin engine turn id must be a UUID');
    const controller = new AbortController();
    const active: ActiveTurn = { turnId, controller, model: model.id, effort: input.effort };
    this.#active.set(id, active);
    this.#modelByChat.set(id, { model: model.id, effort: input.effort });
    this.#emit(id, 'turn.start', { provider: PLUGIN_ENGINE_CHAT_PROVIDER, model: model.id, local: true }, turnId);
    const images = attachments.flatMap((attachment) => (attachment.type === 'image' ? [{ mediaType: attachment.mediaType, data: attachment.data }] : []));
    active.completed = this.#run(runtime, id, input.text, model.id, input.effort, active, images);
    void active.completed;
    return { turnId, queued: false, queuePosition: 0 };
  }

  async cancel(id: string): Promise<{ cancelled: boolean }> {
    const active = this.#active.get(id);
    if (active) active.controller.abort();
    const cancelledReview = this.#settleReviews(id, 'aborted');
    return { cancelled: active !== undefined || cancelledReview };
  }

  async deleteChat(id: string): Promise<{ deleted: boolean }> {
    const runtime = await this.#runtimeFor();
    const active = this.#active.get(id);
    active?.controller.abort();
    this.#settleReviews(id, 'aborted');
    // The reviewed turn owns the same chat lock as removal. Resolving an
    // in-flight card before awaiting it prevents a delete from stranding a
    // native turn at the review boundary.
    await active?.completed;
    await runtime.removeChat(id);
    this.#modelByChat.delete(id);
    this.#sequences.delete(id);
    return { deleted: true };
  }

  /** Existing composer affordances remain harmlessly read-only in this beta. */
  async settings(): Promise<Pick<SettingsState, 'autoApprove'>> {
    return { autoApprove: { ...NO_AUTO_APPROVE } };
  }

  async shareState(): Promise<ShareState> {
    return { ask: false, unseen: 0, local: true };
  }

  async share(): Promise<ShareState> {
    return { ask: false, unseen: 0, local: true };
  }

  async saveChat(): Promise<{ messages: number }> {
    return { messages: 0 };
  }

  /** The existing Global prompt UI now reads plugin-owned durable state. */
  async instructions(): Promise<InstructionsState> {
    const runtime = await this.#runtimeFor();
    const [instructions, ruleOverride] = await Promise.all([runtime.instructions.read(), runtime.rules.read()]);
    return {
      text: instructions?.text ?? '',
      updatedAt: instructions?.updatedAt ?? null,
      maxChars: MAX_USER_INSTRUCTION_CHARS,
      builtIn: PLUGIN_ENGINE_NATIVE_READ_ONLY_BASE_SYSTEM_PROMPT,
      rules: ruleOverride?.text ?? PLUGIN_ENGINE_NATIVE_READ_ONLY_BASE_SYSTEM_PROMPT,
      rulesEdited: ruleOverride !== null,
      maxRules: MAX_SYSTEM_RULES_CHARS,
      memoryPage: null,
    };
  }

  async saveInstructions(text: string): Promise<InstructionsState> {
    const runtime = await this.#runtimeFor();
    this.#assertNoActiveTurns('instructions');
    await runtime.instructions.save(text);
    this.#discardRuntime();
    return this.instructions();
  }

  async saveRules(rules: string | null): Promise<InstructionsState> {
    const runtime = await this.#runtimeFor();
    this.#assertNoActiveTurns('rules');
    await runtime.rules.save(rules);
    this.#discardRuntime();
    return this.instructions();
  }

  /**
   * Runs a graph-policy write only while no local turn can retain an older
   * policy snapshot, then rebuilds before the next request. The callback is
   * intentionally storage-agnostic so the app keeps graph scoping at its
   * Logseq/FileStorage boundary.
   */
  async updatePrivacy<T>(write: () => Promise<T>): Promise<T> {
    if (this.#privacyUpdating) throw new Error('A privacy policy change is already in progress.');
    this.#assertNoActiveTurns('privacy rules');
    this.#privacyUpdating = true;
    try {
      const saved = await write();
      this.#discardRuntime();
      return saved;
    } finally {
      this.#privacyUpdating = false;
    }
  }

  subscribe(chatId: string, _after: number, onEvent: (event: BridgeEvent) => void, onState: (connection: ConnState) => void): () => void {
    const subscriber: Subscriber = { onEvent, onState };
    let subscribers = this.#subscribers.get(chatId);
    if (!subscribers) {
      subscribers = new Set();
      this.#subscribers.set(chatId, subscribers);
    }
    subscribers.add(subscriber);
    onState({ state: 'live', mode: 'direct' });
    return () => {
      const current = this.#subscribers.get(chatId);
      current?.delete(subscriber);
      if (current?.size === 0) this.#subscribers.delete(chatId);
    };
  }

  #meta(chat: { id: string; title: string; createdAt: number; updatedAt: number }): ChatMeta {
    const selected = this.#modelByChat.get(chat.id);
    return {
      id: chat.id,
      title: chat.title,
      createdAt: chat.createdAt,
      updatedAt: chat.updatedAt,
      ...(selected ? { provider: PLUGIN_ENGINE_CHAT_PROVIDER, model: selected.model, effort: selected.effort } : {}),
    };
  }

  #assertNoActiveTurns(subject: string): void {
    if (this.#active.size > 0) throw new Error(`Stop the active local reply before changing global ${subject}.`);
  }

  /** A rebuilt runtime picks up changed system text before the next model call. */
  #discardRuntime(): void {
    this.#runtime = null;
    this.#runtimePromise = null;
  }

  async #runtimeFor(): Promise<PluginEngineNativeReadOnlyRuntime> {
    if (this.#runtime) return this.#runtime;
    if (!this.#runtimePromise) {
      const pending = this.#options.createRuntime(
        (chatId) => ({ append: (type, data, turnId) => this.#emit(chatId, type, data, turnId) }),
        {
          request: (chatId, turnId, request) => this.#requestReview(chatId, turnId, request),
          resolved: (view, outcome, detail) => this.#resolveReview(view, outcome, detail),
          cancel: (chatId) => {
            void this.cancel(chatId);
          },
          notice: (chatId, turnId, message) => this.#emit(chatId, 'notice', { message }, turnId),
          progress: (view, completed, total) => this.#emit(view.chatId, 'approval.progress', { id: view.id, done: completed, total }, view.turnId),
          endTurn: () => undefined,
        },
      );
      this.#runtimePromise = pending;
      void pending.then(
        (runtime) => {
          if (this.#runtimePromise === pending) this.#runtime = runtime;
        },
        () => {
          if (this.#runtimePromise === pending) this.#runtimePromise = null;
        },
      );
    }
    return this.#runtimePromise;
  }

  async #run(runtime: PluginEngineNativeReadOnlyRuntime, chatId: string, text: string, model: string, effort: SendInput['effort'], active: ActiveTurn, images: readonly { mediaType: string; data: string }[] = []): Promise<void> {
    let streamed = false;
    // Images reach only this turn's generations; the durable journal keeps the text.
    const detachImages = images.length > 0 ? this.#options.nativeQwen?.attachImages?.(active.controller.signal, images) : undefined;
    // Text appears as it is generated; the final event then carries only what
    // was not streamed (nothing, unless the transport cannot stream).
    const unstream = this.#options.nativeQwen?.streamTo?.(active.controller.signal, (delta) => {
      streamed = true;
      this.#emit(chatId, 'text.delta', { text: delta }, active.turnId);
    });
    try {
      const nativeQwen = this.#options.nativeQwen;
      if (nativeQwen && nativeQwen.status(model) !== 'ready') {
        // Progress belongs in the live run receipt, not as a permanent chat
        // notice below a completed answer.
        this.#emit(chatId, 'status', { text: 'Preparing browser-local model' }, active.turnId);
        await nativeQwen.prepare(model);
        if (active.controller.signal.aborted) {
          const error = new Error('The request was aborted.');
          error.name = 'AbortError';
          throw error;
        }
      }
      if (nativeQwen) this.#emit(chatId, 'status', { text: 'Generating with browser-local model' }, active.turnId);
      const result = await runtime.turnRunner.run({
        chatId,
        turnId: active.turnId,
        text,
        model,
        contextTokens: this.#options.contextTokens,
        effort,
        signal: active.controller.signal,
      });
      if (result.completion.thinking) this.#emit(chatId, 'thinking.delta', { text: result.completion.thinking }, active.turnId);
      if (result.completion.text && !streamed) this.#emit(chatId, 'text.delta', { text: result.completion.text }, active.turnId);
      if (result.completion.doneReason === 'length') this.#emit(chatId, 'notice', { message: PLUGIN_ENGINE_LENGTH_NOTICE }, active.turnId);
      this.#emit(chatId, 'turn.end', { stopReason: result.completion.doneReason === 'length' ? 'length' : 'end', ...(result.completion.usage ? { usage: result.completion.usage } : {}) }, active.turnId);
    } catch (error) {
      const stopped = active.controller.signal.aborted || (error instanceof Error && error.name === 'AbortError');
      this.#emit(chatId, 'error', { message: safeFailure(error, stopped) }, active.turnId);
      this.#emit(chatId, 'turn.end', { stopReason: stopped ? 'cancelled' : 'error' }, active.turnId);
    } finally {
      unstream?.();
      detachImages?.();
      // Do not erase a newer active turn if a caller opened a replacement
      // after this task finished its last event.
      if (this.#active.get(chatId) === active) this.#active.delete(chatId);
    }
  }

  /** Converts the native review request into the exact card record the panel already renders. */
  #requestReview(chatId: string, turnId: string, request: ApprovalRequest): Promise<ApprovalResponse> {
    const id = this.#options.createApprovalId();
    if (!isEngineChatId(id)) throw new Error('Plugin engine approval id must be a UUID');
    if (this.#reviews.has(id)) throw new Error('Plugin engine approval id must be unique while a card is pending');
    const view: ApprovalView = {
      ...request,
      warnings: [...request.warnings],
      id,
      chatId,
      turnId,
      createdAt: this.#options.now(),
    };
    const active = this.#active.get(chatId);
    // A card must have a selected, still-running native chat to own it. This
    // also fails closed if close/delete won the race with a tool result.
    if (!active || active.turnId !== turnId || active.controller.signal.aborted) {
      return Promise.resolve({ view, decision: { decision: 'reject', reason: 'cancelled' } });
    }
    return new Promise<ApprovalResponse>((resolve) => {
      this.#reviews.set(id, { view, resolve, settled: false });
      this.#emit(chatId, 'approval.request', view as unknown as Record<string, unknown>, turnId);
    });
  }

  /** Implements the legacy ChangeCards decision endpoint for native cards. */
  async decide(approvalId: string, decision: 'apply' | 'reject' | 'apply-all' | 'abort', _note?: string, accepted?: readonly string[]): Promise<{ ok: boolean }> {
    const pending = this.#reviews.get(approvalId);
    if (!pending || pending.settled || decision === 'apply-all') return { ok: false };
    const active = this.#active.get(pending.view.chatId);
    if (!active || active.turnId !== pending.view.turnId || active.controller.signal.aborted) return { ok: false };
    const response: ApprovalDecision =
      decision === 'apply'
        ? { decision: 'apply', ...(accepted === undefined ? {} : { accepted: [...accepted] }), reason: 'user', signal: active.controller.signal }
        : decision === 'abort'
          ? { decision: 'reject', reason: 'aborted' }
          : { decision: 'reject', reason: 'user' };
    pending.settled = true;
    if (decision === 'apply') this.#emit(pending.view.chatId, 'approval.applying', { id: pending.view.id }, pending.view.turnId);
    pending.resolve({ view: pending.view, decision: response });
    return { ok: true };
  }

  #settleReviews(chatId: string, reason: Extract<ApprovalDecision['reason'], 'aborted' | 'cancelled'>): boolean {
    let settled = false;
    for (const pending of this.#reviews.values()) {
      if (pending.view.chatId !== chatId || pending.settled) continue;
      pending.settled = true;
      pending.resolve({ view: pending.view, decision: { decision: 'reject', reason } });
      settled = true;
    }
    return settled;
  }

  #resolveReview(view: ApprovalView, outcome: 'applied' | 'rejected' | 'failed' | 'aborted', detail: string): void {
    const pending = this.#reviews.get(view.id);
    if (pending?.view === view) this.#reviews.delete(view.id);
    this.#emit(view.chatId, 'approval.resolved', { id: view.id, outcome, detail }, view.turnId);
  }

  #emit(chatId: string, type: string, data: Record<string, unknown>, turnId?: string): void {
    const seq = (this.#sequences.get(chatId) ?? 0) + 1;
    this.#sequences.set(chatId, seq);
    const event: BridgeEvent = { seq, epoch: EPOCH, type, ts: this.#options.now(), data: { ...data }, ...(turnId === undefined ? {} : { turnId }) };
    for (const subscriber of this.#subscribers.get(chatId) ?? []) subscriber.onEvent(event);
  }
}
