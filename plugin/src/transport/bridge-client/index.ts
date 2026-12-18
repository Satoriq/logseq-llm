import type { CodexStatus, ClaudeStatus, ClaudeSource } from '../../../../core/src/contracts/bridge-api.ts';
import type { PromptView } from '../../../../core/src/contracts/prompt-view.ts';
import { PAIRING_PATH } from '../../../../core/src/contracts/bridge-pairing.ts';
import { isRecord } from '../../../../core/src/shared/guards.ts';
import type { WorkLimits } from '../../../../core/src/contracts/work-limits.ts';
import type {
  BridgeAgentAction,
  BridgeAgentStatus,
  BridgeMicrophoneLauncherResult,
  BridgeMicrophoneLauncherStatus,
  ApiKeyStatus,
  ChatMeta,
  ChatState,
  CodexSource,
  InstructionsState,
  PrivacyLists,
  ProviderInfo,
  SettingsState,
  ShareState,
  Job,
} from '../../contracts/plugin-contracts';

import { readApprovalView } from '../../../../core/src/contracts/approval-view-reader.ts';
import { BridgeTransport } from './bridge-transport.ts';
import { ChatEventStream } from './chat-event-stream.ts';
import { checkedJobs, checkedList } from './response-checks.ts';
import { parseBridgeEvent } from '../../../../core/src/contracts/bridge-event-parser.ts';
import type { ApprovalUserDecision } from '../../../../core/src/contracts/approval.ts';
import type { BridgeClientOptions, CardAnswer, ChatSubscriber, ConnState, SendInput } from './types';
import { COMPACT_TIMEOUT_MS } from './bridge-client-constants.ts';

export type { CardAnswer, ChatSubscriber, ConnState, HttpResult, ProxyRequest, SendInput } from './types';
export { BridgeError } from './bridge-error.ts';

/** The local bridge's routes, as the panel uses them. `BridgeTransport` carries the requests. */
export class BridgeClient {
  readonly #transport: BridgeTransport;
  readonly #prepareSend: BridgeClientOptions['prepareSend'];

  constructor(options: BridgeClientOptions) {
    this.#transport = new BridgeTransport(options);
    this.#prepareSend = options.prepareSend;
  }

  get mode(): ConnState['mode'] {
    return this.#transport.mode;
  }

  set mode(mode: ConnState['mode']) {
    this.#transport.mode = mode;
  }

  #call<T>(method: string, path: string, body?: unknown): Promise<T> {
    return this.#transport.request<T>({ method, path, body });
  }

  health(timeoutMs?: number): Promise<{ ok: boolean; version?: string; scope?: string }> {
    return this.#transport.request({ method: 'GET', path: '/v1/health', timeoutMs });
  }

  /** The panel's token for the one-time secret whose hash it left beside the Bridge. Needs no token itself. */
  async pair(secret: string, timeoutMs: number): Promise<string | null> {
    const body = { secret };
    const reply = await this.#transport.request<unknown>({ method: 'POST', path: PAIRING_PATH, body, timeoutMs });
    return isRecord(reply) && typeof reply.token === 'string' && reply.token !== '' ? reply.token : null;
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
  async importChat(
    title: string,
    imported: readonly { role: 'user' | 'assistant'; text: string }[],
  ): Promise<ChatMeta> {
    return (await this.#call<{ chat: ChatMeta }>('POST', '/v1/chats', { title, imported })).chat;
  }

  /** A chat with its stored activity and open cards checked like live events; a malformed one is left out. */
  async chat(id: string): Promise<ChatState> {
    const state = await this.#call<ChatState>('GET', `/v1/chats/${encodeURIComponent(id)}`);
    return {
      ...state,
      ...(state.activity ? { activity: checkedList(state.activity, parseBridgeEvent) } : {}),
      ...(state.approvals ? { approvals: checkedList(state.approvals, readApprovalView) } : {}),
    };
  }

  async preview(id: string | null, input: SendInput): Promise<PromptView> {
    const prepared = this.#prepareSend ? await this.#prepareSend(input) : input;
    return this.#call('POST', id ? `/v1/chats/${encodeURIComponent(id)}/preview` : '/v1/preview', prepared);
  }

  prompt(id: string, turnId: string): Promise<PromptView> {
    return this.#call('GET', `/v1/chats/${encodeURIComponent(id)}/prompt?turn=${encodeURIComponent(turnId)}`);
  }

  async send(id: string, input: SendInput): Promise<{ turnId: string; queued: boolean; queuePosition: number }> {
    const prepared = this.#prepareSend ? await this.#prepareSend(input) : input;
    return this.#call('POST', `/v1/chats/${encodeURIComponent(id)}/messages`, prepared);
  }

  decide(approvalId: string, decision: ApprovalUserDecision, answer: CardAnswer = {}): Promise<{ ok: boolean }> {
    return this.#call('POST', `/v1/approvals/${encodeURIComponent(approvalId)}`, {
      decision,
      ...(answer.note ? { note: answer.note } : {}),
      ...(answer.accepted ? { accepted: answer.accepted } : {}),
    });
  }

  /** Takes back a change the Bridge made without asking (a memory, on its "Remembered" line). */
  undoChange(approvalId: string): Promise<{ ok: boolean }> {
    return this.#call('POST', `/v1/approvals/${encodeURIComponent(approvalId)}/undo`, {});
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
  graphEvents(
    uuids: readonly string[],
    found?: Record<string, { uuid: string; ordinal: number }[]>,
  ): Promise<{ ok: boolean }> {
    return this.#call('POST', '/v1/graph-events', {
      uuids: [...uuids],
      ...(found && Object.keys(found).length > 0 ? { found } : {}),
    });
  }

  /** Web search for @ai answers from Bridge models that can search (Claude, Codex). */
  saveWorkerWeb(on: boolean): Promise<SettingsState> {
    return this.#call('POST', '/v1/settings', { workerWeb: on });
  }

  /** Claude summarizes the chat's earlier part in its own session. Can take a minute on a long chat. */
  async compact(chatId: string, provider: string, model: string): Promise<{ preTokens?: number; postTokens?: number }> {
    const { compacted } = await this.#transport.request<{ compacted: { preTokens?: number; postTokens?: number } }>({
      method: 'POST',
      path: `/v1/chats/${encodeURIComponent(chatId)}/compact`,
      body: { provider, model },
      timeoutMs: COMPACT_TIMEOUT_MS,
    });
    return compacted;
  }

  /** The API providers and whether each has a key saved. Never a key itself. */
  async apiKeys(): Promise<ApiKeyStatus[]> {
    return (await this.#call<{ keys: ApiKeyStatus[] }>('GET', '/v1/keys')).keys;
  }

  /** The Bridge puts the key in the system's password store; the panel keeps no copy. */
  async saveApiKey(provider: string, key: string): Promise<ApiKeyStatus[]> {
    return (await this.#call<{ keys: ApiKeyStatus[] }>('POST', '/v1/keys', { provider, key })).keys;
  }

  async removeApiKey(provider: string): Promise<ApiKeyStatus[]> {
    return (await this.#call<{ keys: ApiKeyStatus[] }>('POST', '/v1/keys', { provider, remove: true })).keys;
  }

  saveAiTagEnabled(on: boolean): Promise<SettingsState> {
    return this.#call('POST', '/v1/settings', { aiTagEnabled: on });
  }

  saveMemoryAuto(on: boolean): Promise<SettingsState> {
    return this.#call('POST', '/v1/settings', { memoryAuto: on });
  }

  saveWorkLimits(workLimits: WorkLimits): Promise<unknown> {
    return this.#call('POST', '/v1/settings', { workLimits });
  }

  /** Words of the AI Memory page the Bridge sends with each message; 0 sends none. */
  saveMemoryWords(words: number): Promise<SettingsState> {
    return this.#call('POST', '/v1/settings', { memoryWords: words });
  }

  codexStatus(): Promise<CodexStatus> {
    return this.#call('GET', '/v1/codex-status');
  }

  claudeStatus(): Promise<ClaudeStatus> {
    return this.#call('GET', '/v1/claude-status');
  }

  saveClaudeSource(source: ClaudeSource): Promise<SettingsState> {
    return this.#call('POST', '/v1/settings', { claudeSource: source });
  }

  /** Which Codex the Bridge runs: the ChatGPT extension's copy or the standalone CLI. */
  saveCodexSource(source: CodexSource): Promise<SettingsState> {
    return this.#call('POST', '/v1/settings', { codexSource: source });
  }

  /** The answer to a search_knowledge request: block refs from the note index, or why not. */
  completeNoteSearch(
    id: string,
    result: { refs: readonly { uuid: string; ordinal: number }[] } | { error: string },
  ): Promise<{ ok: boolean }> {
    return this.#call(
      'POST',
      `/v1/note-search/${encodeURIComponent(id)}`,
      'refs' in result ? { ok: true, refs: [...result.refs] } : { ok: false, message: result.error },
    );
  }

  /** One graph's privacy lists and banned words, which the Bridge then enforces for that graph. */
  syncPrivacy(privacySync: { graph: string; rules: PrivacyLists; bannedWords: string[] }): Promise<SettingsState> {
    return this.#call('POST', '/v1/settings', { privacySync });
  }

  /** Reads what starts the Bridge at login; no commands or paths are exposed to the panel. */
  agentStatus(): Promise<BridgeAgentStatus> {
    return this.#call<{ agent: BridgeAgentStatus }>('GET', '/v1/agent').then((result) => result.agent);
  }

  /** The Bridge accepts only these fixed actions, and the ones that change its start at login only confirmed. */
  agentAction(action: 'install' | 'restart' | 'uninstall', confirm = false): Promise<BridgeAgentAction> {
    return this.#call<{ agent: BridgeAgentAction }>('POST', '/v1/agent', {
      action,
      ...(action === 'restart' ? {} : { confirm }),
    }).then((result) => result.agent);
  }

  /** Whether this Bridge can build the macOS "Logseq + Mic" launcher (an older Bridge answers 404). */
  microphoneLauncherStatus(): Promise<BridgeMicrophoneLauncherStatus> {
    return this.#call<{ launcher: BridgeMicrophoneLauncherStatus }>('GET', '/v1/microphone-launcher').then(
      (result) => result.launcher,
    );
  }

  /** Builds "Logseq + Mic" and puts it in the Dock in Logseq's place: only from the visible dialog button. */
  setUpMicrophoneLauncher(): Promise<BridgeMicrophoneLauncherResult> {
    return this.#call<{ launcher: BridgeMicrophoneLauncherResult }>('POST', '/v1/microphone-launcher', {
      confirm: true,
    }).then((result) => result.launcher);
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
    return checkedJobs((await this.#call<{ jobs: Job[] }>('GET', '/v1/inbox')).jobs);
  }

  async decideInbox(id: string, decision: 'apply' | 'reject' | 'run'): Promise<Job[]> {
    return checkedJobs((await this.#call<{ jobs: Job[] }>('POST', `/v1/inbox/${id}`, { decision })).jobs);
  }

  steer(id: string, turnId: string, text: string): Promise<{ ok: boolean }> {
    return this.#call('POST', `/v1/chats/${encodeURIComponent(id)}/steer`, { turnId, text });
  }

  cancel(id: string): Promise<{ cancelled: boolean }> {
    return this.#call('POST', `/v1/chats/${encodeURIComponent(id)}/cancel`, {});
  }

  /** Disables the API safety deadline only for the current turn named by the warning card. */
  continueWithoutTimeout(id: string, turnId: string): Promise<{ continued: boolean }> {
    return this.#call('POST', `/v1/chats/${encodeURIComponent(id)}/continue`, { turnId });
  }

  /** Follows a chat's events from `after`. Returns a function that stops it. */
  subscribe(chatId: string, after: number, subscriber: ChatSubscriber): () => void {
    const stream = new ChatEventStream(this.#transport, { chatId, after, subscriber });
    void stream.run();
    return () => stream.stop();
  }
}
