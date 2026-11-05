import { randomUUID } from 'node:crypto';
import type { AuditLog } from '../audit.ts';
import { EventLog } from '../events.ts';
import { log } from '../log.ts';
import type { Effort, Provider, ProviderEvent, TurnMode } from '../providers/types.ts';
import { audience, transcriptFor } from './store.ts';
import type { ChatOptions, ChatStore } from './store.ts';

export type StartTurnInput = {
  text: string;
  providerId: string;
  model?: string;
  effort: Effort;
  /** UUIDs of the current page / selected blocks. Only ids: the bridge reads content itself. */
  contextUuids: string[];
  /** Web search on for this message. Refused for providers that can't search. */
  web?: boolean;
  mode?: TurnMode;
  options?: ChatOptions;
  /** What to show for this message, when its text is a prompt built for the model. */
  display?: string;
};

export class TurnError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type ActiveTurn = { turnId: string; controller: AbortController };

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
  #onSettled: ((chatId: string) => void) | undefined;

  constructor(opts: { store: ChatStore; providers: Provider[]; audit: AuditLog; epoch: string; onSettled?: (chatId: string) => void }) {
    this.#store = opts.store;
    this.#providers = new Map(opts.providers.map((p) => [p.id, p]));
    this.#audit = opts.audit;
    this.epoch = opts.epoch;
    this.#onSettled = opts.onSettled;
  }

  /** Called when a turn is cancelled or ends (e.g. to reject approvals still waiting). */
  set onSettled(fn: ((chatId: string) => void) | undefined) {
    this.#onSettled = fn;
  }

  providers(): Provider[] {
    return [...this.#providers.values()];
  }

  eventLog(chatId: string): EventLog {
    let l = this.#logs.get(chatId);
    if (!l) {
      l = new EventLog(this.epoch);
      this.#logs.set(chatId, l);
    }
    return l;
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
    const all = await this.#store.messages(chatId);
    const seen = new Set(transcriptFor(all, provider, share?.upTo));
    const unseen = all.filter((m) => !seen.has(m));
    const sentTo = audience(all);
    return {
      ask: all.slice(share?.asked ?? 0).some((m) => !seen.has(m)),
      unseen: unseen.length,
      local: unseen.some((m) => sentTo(m).locality !== 'cloud'),
    };
  }

  /** Your answer. Yes covers everything said so far; what comes later needs its own answer. */
  async share(chatId: string, providerId: string, yes: boolean): Promise<void> {
    const provider = this.#provider(providerId);
    if (this.#active.has(chatId)) throw new TurnError(409, 'a turn is running in this chat');
    const chat = await this.#store.get(chatId);
    if (!chat) throw new TurnError(404, 'chat not found');
    const count = (await this.#store.messages(chatId)).length;
    const upTo = yes ? count : (chat.shares?.[provider.id]?.upTo ?? 0);
    await this.#store.update(chatId, { shares: { ...chat.shares, [provider.id]: { asked: count, upTo } } });
    await this.#audit.record({ kind: 'consent', chatId, provider: provider.id, outcome: yes ? `shared ${count} messages` : 'not shared' });
    if (yes) await provider.onShared?.(chatId);
  }

  async start(chatId: string, input: StartTurnInput): Promise<{ turnId: string; done: Promise<void> }> {
    const chat = await this.#store.get(chatId);
    if (!chat) throw new TurnError(404, 'chat not found');
    if (this.#active.has(chatId)) throw new TurnError(409, 'a turn is already running in this chat');
    const provider = this.#provider(input.providerId);
    const models = await provider.models();
    const model = models.find((m) => m.id === (input.model ?? models[0]?.id));
    if (!model) throw new TurnError(400, `unknown model "${input.model ?? ''}" for provider "${provider.id}"`);
    const web = input.web === true;
    if (web && !provider.webSearch) throw new TurnError(400, `web search isn't available for ${provider.label}`);
    if (!model.efforts.includes(input.effort)) {
      throw new TurnError(400, `effort "${input.effort}" is not supported by ${model.id}`);
    }
    const options = input.options ?? {};
    if (options.fallback !== undefined && !models.some((m) => m.id === options.fallback)) {
      throw new TurnError(400, `unknown backup model "${options.fallback}" for provider "${provider.id}"`);
    }

    const turnId = randomUUID();
    const controller = new AbortController();
    this.#active.set(chatId, { turnId, controller });
    const events = this.eventLog(chatId);

    try {
      await this.#store.append(chatId, {
        role: 'user',
        parts: [{ type: 'text', text: input.text }],
        meta: { turnId, provider: provider.id, locality: provider.locality, contextUuids: input.contextUuids, ...(web ? { web: true } : {}), ...(input.mode ? { mode: input.mode } : {}), ...(input.display ? { display: input.display } : {}) },
      });
      await this.#store.update(chatId, { provider: provider.id, model: model.id, effort: input.effort, options: { ...options, web } });
    } catch (err) {
      this.#active.delete(chatId);
      throw err;
    }

    events.append('turn.start', { provider: provider.id, model: model.id, effort: input.effort, locality: provider.locality, web }, turnId);
    await this.#audit.record({
      kind: 'turn.start',
      chatId,
      turnId,
      provider: provider.id,
      model: model.id,
      effort: input.effort,
      locality: provider.locality,
      sentUuids: [],
      ...(web ? { web: true } : {}),
    });

    const done = this.#run(chatId, turnId, provider, model.id, input.effort, web, input.mode, options, controller, events);
    return { turnId, done };
  }

  cancel(chatId: string): boolean {
    const active = this.#active.get(chatId);
    if (!active) return false;
    active.controller.abort();
    this.#onSettled?.(chatId);
    return true;
  }

  cancelAll(): void {
    for (const a of this.#active.values()) a.controller.abort();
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
    controller: AbortController,
    events: EventLog,
  ): Promise<void> {
    let text = '';
    let stopReason = 'error';
    let usage: Record<string, number> | undefined;
    let fast = false;
    try {
      const all = await this.#store.messages(chatId);
      const chat = await this.#store.get(chatId);
      const messages = transcriptFor(all, provider, chat?.shares?.[provider.id]?.upTo);
      const before = all.at(-2);
      if (before && !messages.includes(before)) {
        events.append('notice', { message: `${provider.label} can't see the earlier messages in this chat, because you didn't share them.` }, turnId);
      }
      const emit = (ev: ProviderEvent): void => {
        if (controller.signal.aborted) return;
        if (ev.type === 'text.delta') text += ev.text;
        // Web searches are logged as having happened, never with the query.
        if (ev.type === 'tool.start' && ev.name === 'web_search') void this.#audit.record({ kind: 'tool', chatId, turnId, tool: 'web_search', locality: provider.locality });
        const { type, ...data } = ev;
        events.append(type, data as Record<string, unknown>, turnId);
      };
      const result = await provider.runTurn({ chatId, turnId, messages, model: modelId, effort, web, ...(mode ? { mode } : {}), options, signal: controller.signal, emit });
      stopReason = controller.signal.aborted ? 'cancelled' : result.stopReason;
      usage = result.usage;
      fast = result.fast === true;
      if (result.stopReason === 'error') {
        events.append('error', { message: result.error ?? 'provider error' }, turnId);
      }
    } catch (err) {
      stopReason = controller.signal.aborted ? 'cancelled' : 'error';
      if (stopReason === 'error') {
        log.error('turn failed', { chatId, turnId, provider: provider.id, error: (err as Error).message });
        events.append('error', { message: (err as Error).message }, turnId);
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
      } catch (err) {
        log.error('could not store assistant message', { chatId, turnId, error: (err as Error).message });
      }
      this.#active.delete(chatId);
      this.#onSettled?.(chatId);
      events.append('turn.end', { stopReason, ...(usage ? { usage } : {}), ...(fast ? { fast: true } : {}) }, turnId);
      await this.#audit.record({ kind: 'turn.end', chatId, turnId, provider: provider.id, model: modelId, outcome: stopReason });
    }
  }
}
