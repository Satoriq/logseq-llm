import type { BridgeAgentAction, BridgeAgentStatus, BridgeEvent, ApiKeyStatus, ChatMeta, ChatState, CodexSource, InstructionsState, PrivacyLists, ProviderInfo, SettingsState, ShareState, Job } from '../../contracts/plugin-contracts';
import { parseJson } from '../../shared/json-utils.ts';
import type { BridgeClientOptions, ConnState, HttpResult, ProxyRequest, SendInput } from './types';

export type { ConnState, HttpResult, ProxyRequest, SendInput } from './types';

/**
 * Client for the local bridge.
 * - direct: fetch from the plugin iframe to http://127.0.0.1:<port>, events streamed over SSE.
 * - proxy:  if direct fetch is blocked (e.g. Chromium's Local Network Access rules), requests
 *           go through logseq.Net (the Logseq app makes them), and events are long-polled.
 */

/** Electron can reject a local fetch as AbortError (not just TypeError) when its local-network
    policy changes underneath a plugin iframe. That is a transport failure, so use Logseq.Net. */
function shouldUseProxy(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  const value = error as { name?: unknown; message?: unknown } | null;
  const name = typeof value?.name === 'string' ? value.name : '';
  const message = typeof value?.message === 'string' ? value.message : '';
  return name === 'AbortError' || /signal is aborted|failed to fetch|network(?:\s|$)/i.test(message);
}

export class BridgeError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class BridgeClient {
  readonly baseUrl: string;
  mode: 'direct' | 'proxy' = 'direct';
  #token: string;
  #proxy: ProxyRequest | undefined;
  #fetch: typeof fetch;
  #prepareSend: ((input: SendInput) => Promise<SendInput>) | undefined;

  constructor(options: BridgeClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.#token = options.token.trim();
    this.#proxy = options.proxy;
    this.#fetch = options.fetchImpl ?? fetch.bind(globalThis);
    this.#prepareSend = options.prepareSend;
  }

  #headers(extra: Record<string, string> = {}): Record<string, string> {
    // The browser may safely probe only `/v1/health` before a user has pasted a token. All
    // protected routes still fail server-side if a token is absent.
    return { ...(this.#token === '' ? {} : { Authorization: `Bearer ${this.#token}` }), ...extra };
  }

  async #call<T>(method: string, path: string, body?: unknown, timeoutMs = 20_000): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const headers = this.#headers(body !== undefined ? { 'Content-Type': 'application/json' } : {});
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    let response: HttpResult;
    if (this.mode === 'direct') {
      const abortController = new AbortController();
      const timeout = setTimeout(() => abortController.abort(), timeoutMs);
      try {
        const fetchResponse = await this.#fetch(url, { method, headers, ...(payload !== undefined ? { body: payload } : {}), signal: abortController.signal });
        const responseText = await fetchResponse.text();
        response = { status: fetchResponse.status, json: responseText ? parseJson(responseText) : null };
      } catch (error) {
        // A direct network policy failure never produced an HTTP answer. Use Logseq.Net, which
        // originates from the host app instead of the plugin iframe.
        if (shouldUseProxy(error) && this.#proxy) {
          this.mode = 'proxy';
          return this.#call(method, path, body, timeoutMs);
        }
        throw new BridgeError(0, `cannot reach the bridge at ${this.baseUrl} (${(error as Error).message})`);
      } finally {
        clearTimeout(timeout);
      }
    } else {
      const proxy = this.#proxy;
      if (!proxy) throw new BridgeError(0, 'no proxy transport');
      try {
        response = await proxy({ url, method, headers, ...(payload !== undefined ? { body: payload } : {}), timeoutMs });
      } catch (error) {
        throw new BridgeError(0, `cannot reach the bridge at ${this.baseUrl} (${(error as Error).message})`);
      }
    }
    if (response.status < 200 || response.status >= 300) {
      const errorMessage = (response.json as { error?: unknown } | null)?.error;
      throw new BridgeError(response.status, typeof errorMessage === 'string' ? errorMessage : `HTTP ${response.status}`);
    }
    return response.json as T;
  }

  health(timeoutMs = 20_000): Promise<{ ok: boolean; version?: string; scope?: string }> {
    return this.#call('GET', '/v1/health', undefined, timeoutMs);
  }

  async providers(): Promise<ProviderInfo[]> {
    return (await this.#call<{ providers: ProviderInfo[] }>('GET', '/v1/providers')).providers;
  }

  async chats(): Promise<ChatMeta[]> {
    return (await this.#call<{ chats: ChatMeta[] }>('GET', '/v1/chats')).chats;
  }

  async createChat(title: string): Promise<ChatMeta> {
    return (await this.#call<{ chat: ChatMeta }>('POST', '/v1/chats', { title })).chat;
  }

  /** A browser-local chat continued here. The Bridge keeps its messages local until you share them. */
  async importChat(title: string, imported: readonly { role: 'user' | 'assistant'; text: string }[]): Promise<ChatMeta> {
    return (await this.#call<{ chat: ChatMeta }>('POST', '/v1/chats', { title, imported })).chat;
  }

  chat(id: string): Promise<ChatState> {
    return this.#call('GET', `/v1/chats/${encodeURIComponent(id)}`);
  }

  async send(id: string, input: SendInput): Promise<{ turnId: string; queued: boolean; queuePosition: number }> {
    const prepared = this.#prepareSend ? await this.#prepareSend(input) : input;
    return this.#call('POST', `/v1/chats/${encodeURIComponent(id)}/messages`, prepared);
  }

  /** `accepted` answers a banned-words card: the blocks to send; every other one is denied. */
  decide(approvalId: string, decision: 'apply' | 'reject' | 'apply-all' | 'abort', note?: string, accepted?: readonly string[]): Promise<{ ok: boolean }> {
    return this.#call('POST', `/v1/approvals/${encodeURIComponent(approvalId)}`, { decision, ...(note ? { note } : {}), ...(accepted ? { accepted } : {}) });
  }

  instructions(): Promise<InstructionsState> {
    return this.#call('GET', '/v1/instructions');
  }

  saveInstructions(text: string): Promise<InstructionsState> {
    return this.#call('POST', '/v1/instructions', { text });
  }

  /** Null goes back to the rules that came with the bridge. */
  saveRules(rules: string | null): Promise<InstructionsState> {
    return this.#call('POST', '/v1/instructions', { rules });
  }

  settings(): Promise<SettingsState> {
    return this.#call('GET', '/v1/settings');
  }

  /** Which Bridge model answers @ai notes; null turns the Bridge's @ai off. */
  saveWorker(worker: { provider: string; model: string } | null): Promise<SettingsState> {
    return this.#call('POST', '/v1/settings', { worker });
  }

  /**
   * Blocks that mention @ai, by id only: the Bridge reads them itself through its privacy filter.
   * `found` is what the panel's note index found for each, also block refs only.
   */
  graphEvents(uuids: readonly string[], found?: Record<string, { uuid: string; ordinal: number }[]>): Promise<{ ok: boolean }> {
    return this.#call('POST', '/v1/graph-events', { uuids: [...uuids], ...(found && Object.keys(found).length > 0 ? { found } : {}) });
  }

  /** Web search for @ai answers from Bridge models that can search (Claude, Codex). */
  saveWorkerWeb(on: boolean): Promise<SettingsState> {
    return this.#call('POST', '/v1/settings', { workerWeb: on });
  }

  /** Claude summarizes the chat's earlier part in its own session. Can take a minute on a long chat. */
  async compact(chatId: string, provider: string, model: string): Promise<{ preTokens?: number; postTokens?: number }> {
    return (await this.#call<{ compacted: { preTokens?: number; postTokens?: number } }>('POST', `/v1/chats/${encodeURIComponent(chatId)}/compact`, { provider, model }, 10 * 60_000)).compacted;
  }

  /** The API providers and whether each has a key in the Keychain. Never a key itself. */
  async apiKeys(): Promise<ApiKeyStatus[]> {
    return (await this.#call<{ keys: ApiKeyStatus[] }>('GET', '/v1/keys')).keys;
  }

  /** The Bridge puts the key in the macOS Keychain; the panel keeps no copy. */
  async saveApiKey(provider: string, key: string): Promise<ApiKeyStatus[]> {
    return (await this.#call<{ keys: ApiKeyStatus[] }>('POST', '/v1/keys', { provider, key })).keys;
  }

  async removeApiKey(provider: string): Promise<ApiKeyStatus[]> {
    return (await this.#call<{ keys: ApiKeyStatus[] }>('POST', '/v1/keys', { provider, remove: true })).keys;
  }

  /** Words of the AI Memory page the Bridge sends with each message; 0 sends none. */
  saveMemoryWords(words: number): Promise<SettingsState> {
    return this.#call('POST', '/v1/settings', { memoryWords: words });
  }

  /** Which Codex the Bridge runs: the ChatGPT extension's copy or the standalone CLI. */
  saveCodexSource(source: CodexSource): Promise<SettingsState> {
    return this.#call('POST', '/v1/settings', { codexSource: source });
  }

  /** The answer to a search_knowledge request: block refs from the note index, or why not. */
  completeNoteSearch(id: string, result: { refs: readonly { uuid: string; ordinal: number }[] } | { error: string }): Promise<{ ok: boolean }> {
    return this.#call('POST', `/v1/note-search/${encodeURIComponent(id)}`, 'refs' in result ? { ok: true, refs: [...result.refs] } : { ok: false, message: result.error });
  }

  /** One graph's privacy lists and banned words, which the Bridge then enforces for that graph. */
  syncPrivacy(privacySync: { graph: string; rules: PrivacyLists; bannedWords: string[] }): Promise<SettingsState> {
    return this.#call('POST', '/v1/settings', { privacySync });
  }

  /** Reads the fixed macOS login-agent state; no commands or paths are exposed to the panel. */
  agentStatus(): Promise<BridgeAgentStatus> {
    return this.#call<{ agent: BridgeAgentStatus }>('GET', '/v1/agent').then((result) => result.agent);
  }

  /** The bridge accepts only its fixed install/restart actions, both from the visible panel. */
  agentAction(action: 'install' | 'restart', confirm = false): Promise<BridgeAgentAction> {
    return this.#call<{ agent: BridgeAgentAction }>('POST', '/v1/agent', { action, ...(action === 'install' ? { confirm } : {}) }).then((result) => result.agent);
  }

  /** Confirms a reviewed SDK-only editor action back to the bridge. */
  completeEditorAction(id: string, ok: boolean, message?: string): Promise<{ ok: boolean }> {
    return this.#call('POST', `/v1/editor-actions/${encodeURIComponent(id)}`, { ok, ...(message ? { message } : {}) });
  }

  /** For good: the chat, its Claude sessions, its @ai request and its lines in the audit log. */
  deleteChat(id: string): Promise<{ deleted: boolean; savedPage?: string }> {
    return this.#call('POST', `/v1/chats/${encodeURIComponent(id)}/delete`, {});
  }

  shareState(id: string, provider: string): Promise<ShareState> {
    return this.#call('GET', `/v1/chats/${encodeURIComponent(id)}/share?provider=${encodeURIComponent(provider)}`);
  }

  share(id: string, provider: string, shareApproved: boolean): Promise<ShareState> {
    return this.#call('POST', `/v1/chats/${encodeURIComponent(id)}/share`, { provider, share: shareApproved });
  }

  /** Starts saving a chat to a page: a card asks first. Zero means nothing is new. */
  saveChat(id: string): Promise<{ messages: number }> {
    return this.#call('POST', `/v1/chats/${id}/save`, {});
  }

  /** Keeps the active graph root only in bridge memory, for bounded local asset images in MCP reads. */
  graphAssets(graph: string, path: string): Promise<{ ok: boolean }> {
    return this.#call('POST', '/v1/graph-assets', { graph, path });
  }

  async inbox(): Promise<Job[]> {
    return (await this.#call<{ jobs: Job[] }>('GET', '/v1/inbox')).jobs;
  }

  async decideInbox(id: string, decision: 'apply' | 'reject' | 'run'): Promise<Job[]> {
    return (await this.#call<{ jobs: Job[] }>('POST', `/v1/inbox/${id}`, { decision })).jobs;
  }

  cancel(id: string): Promise<{ cancelled: boolean }> {
    return this.#call('POST', `/v1/chats/${encodeURIComponent(id)}/cancel`, {});
  }

  /** Disables the API safety deadline only for the current turn named by the warning card. */
  continueWithoutTimeout(id: string, turnId: string): Promise<{ continued: boolean }> {
    return this.#call('POST', `/v1/chats/${encodeURIComponent(id)}/continue`, { turnId });
  }

  /**
   * Follows a chat's events from `after`. Reconnects with backoff and resumes from the last
   * seq it saw, so nothing is lost. Returns a function that stops it.
   */
  subscribe(chatId: string, after: number, onEvent: (event: BridgeEvent) => void, onState: (connectionState: ConnState) => void): () => void {
    let lastSequence = after;
    let stopped = false;
    let retryDelayMs = 1000;
    let abortController: AbortController | null = null;
    // caps=approvals tells the bridge this panel can show approval cards (otherwise writes fail fast).
    const eventPath = (waitSeconds: number): string => `/v1/chats/${encodeURIComponent(chatId)}/events?after=${lastSequence}&caps=approvals${waitSeconds ? `&wait=${waitSeconds}` : ''}`;
    const deliver = (event: BridgeEvent): void => {
      if (typeof event.seq === 'number' && event.seq > lastSequence) lastSequence = event.seq;
      onEvent(event);
    };

    const runDirect = async (): Promise<void> => {
      abortController = new AbortController();
      const streamResponse = await this.#fetch(`${this.baseUrl}${eventPath(0)}`, { headers: this.#headers({ Accept: 'text/event-stream' }), signal: abortController.signal });
      if (!streamResponse.ok || !streamResponse.body) throw new BridgeError(streamResponse.status, `event stream failed (HTTP ${streamResponse.status})`);
      onState({ state: 'live', mode: 'direct' });
      retryDelayMs = 1000;
      const reader = streamResponse.body.getReader();
      const decoder = new TextDecoder();
      let bufferedText = '';
      for (;;) {
        const { value, done: streamDone } = await reader.read();
        if (streamDone) break;
        bufferedText += decoder.decode(value, { stream: true });
        let frameBoundary: number;
        while ((frameBoundary = bufferedText.indexOf('\n\n')) !== -1) {
          const frame = bufferedText.slice(0, frameBoundary);
          bufferedText = bufferedText.slice(frameBoundary + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data: ')) continue;
            const event = parseJson(line.slice(6)) as BridgeEvent | null;
            if (event && typeof event.type === 'string') deliver(event);
          }
        }
      }
      throw new Error('event stream closed');
    };

    const runProxy = async (): Promise<void> => {
      onState({ state: 'live', mode: 'proxy' });
      let epoch: string | null = null;
      while (!stopped) {
        const eventBatch = await this.#call<{ events: BridgeEvent[]; gap: boolean; epoch: string }>('GET', eventPath(25), undefined, 35_000);
        retryDelayMs = 1000;
        // A restarted bridge counts from 1 again; otherwise everything until the old seq would be skipped.
        if (epoch !== null && eventBatch.epoch !== epoch) {
          lastSequence = 0;
          deliver({ seq: 0, epoch: eventBatch.epoch, type: 'log.gap', ts: Date.now(), data: {} });
        }
        epoch = eventBatch.epoch;
        if (eventBatch.gap) deliver({ seq: 0, epoch: eventBatch.epoch, type: 'log.gap', ts: Date.now(), data: {} });
        for (const event of eventBatch.events) deliver(event);
      }
    };

    const loop = async (): Promise<void> => {
      onState({ state: 'connecting', mode: this.mode });
      while (!stopped) {
        try {
          if (this.mode === 'direct') await runDirect();
          else await runProxy();
        } catch (error) {
          if (stopped) return;
          if (this.mode === 'direct' && shouldUseProxy(error) && this.#proxy) {
            this.mode = 'proxy';
            continue;
          }
          onState({ state: 'retrying', mode: this.mode, error: (error as Error).message });
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
          retryDelayMs = Math.min(retryDelayMs * 2, 10_000);
        }
      }
    };
    void loop();
    return () => {
      stopped = true;
      abortController?.abort();
    };
  }
}

