import { setWarningBridgeVersion } from '../../shared/warning-log/index.ts';
import { showLimitPopup } from '../../chat/chat-view/limit-popup.ts';
import { HANDOFF_TEXT, PANEL_TEXT } from './panel-shell-constants.ts';
import type { ChatMeta, ProviderInfo } from '../../contracts/plugin-contracts.ts';
import { routeTab } from '../../workspace/tab-layout/index.ts';
import type { Tab } from '../../workspace/tab-layout/index.ts';
import { handOffMessages } from '../chat-handoff.ts';
import type { PanelDeps } from './types.ts';

/** `plugin` runs models in the browser; `bridge` reaches everything else. */
export type Engine = 'plugin' | 'bridge';
export type EngineChat = { chat: ChatMeta; engine: Engine };
/** Why an engine is not ready; null when it is, or when it isn't set up at all. */
export type EngineFailures = { local: unknown; bridge: unknown };

type EngineClients = Pick<PanelDeps, 'bridge' | 'pluginEngine' | 'doc'>;

export function engineOf(tab: Tab): Engine {
  return tab.engine === 'plugin' ? 'plugin' : 'bridge';
}

export function showsChat(tab: Tab, chatId: string, engine: Engine): boolean {
  return tab.chatId === chatId && engineOf(tab) === engine;
}

function hasModels(providers: readonly ProviderInfo[]): boolean {
  return providers.some((provider) => provider.models.length > 0);
}

/** Runs `load`; gives why it failed, or null. */
async function failureOf(load: () => Promise<void>): Promise<unknown> {
  try {
    await load();
    return null;
  } catch (error) {
    return error;
  }
}

/** The two chat engines behind one panel: their models, their chats, and which one a tab uses. */
export class Engines {
  readonly #clients: EngineClients;
  /** The default model, for a tab that has none of its own. */
  readonly #defaultProvider: () => string;
  readonly #providers: Record<Engine, ProviderInfo[]> = { plugin: [], bridge: [] };
  /** Deliberately separate, even though both engines use UUIDs. */
  readonly #chats: Record<Engine, ChatMeta[]> = { plugin: [], bridge: [] };
  #catalogWarning = '';
  #bridgeVersion = '?';

  constructor(clients: EngineClients, defaultProvider: () => string) {
    this.#clients = clients;
    this.#defaultProvider = defaultProvider;
  }

  get bridgeVersion(): string {
    return this.#bridgeVersion;
  }

  /** One menu, grouped by engine. Picking the other engine in a started chat continues it there. */
  get providers(): ProviderInfo[] {
    return [...this.#providers.plugin, ...this.#providers.bridge];
  }

  get chats(): EngineChat[] {
    return (['plugin', 'bridge'] as const).flatMap((engine) => this.#chats[engine].map((chat) => ({ chat, engine })));
  }

  isReady(engine: Engine): boolean {
    return hasModels(this.#providers[engine]);
  }

  findChat(chatId: string | null, engine: Engine): ChatMeta | undefined {
    return this.#chats[engine].find((chat) => chat.id === chatId);
  }

  addChat(chat: ChatMeta, engine: Engine): void {
    this.#chats[engine].unshift(chat);
  }

  /** Asks both engines; one that fails has no models and no chats. */
  async connect(): Promise<EngineFailures> {
    const local = await failureOf(() => this.loadLocal());
    if (local !== null) this.#forget('plugin');

    const bridge = await failureOf(() => this.loadBridge());
    if (bridge !== null) this.#forget('bridge');

    return { local, bridge };
  }

  async loadLocal(): Promise<void> {
    const client = this.#clients.pluginEngine;
    if (!client) return;

    await client.prepare();
    [this.#providers.plugin, this.#chats.plugin] = await Promise.all([client.providers(), client.chats()]);
  }

  async loadBridge(): Promise<void> {
    const client = this.#clients.bridge;
    if (!client) return;

    const [health, providers, chats] = await Promise.all([client.health(), client.providers(), client.chats()]);
    this.#bridgeVersion = health.version ?? '?';
    setWarningBridgeVersion(this.#bridgeVersion);
    this.#providers.bridge = providers;
    this.#chats.bridge = chats;
  }

  /** Refresh only the menu data. A temporary failure must not clear chats or choices. */
  async refreshModels(): Promise<boolean> {
    const before = JSON.stringify(this.providers);
    await Promise.all(
      (['bridge', 'plugin'] as const).map(async (engine) => {
        const client = engine === 'bridge' ? this.#clients.bridge : this.#clients.pluginEngine;
        const providers = await client?.providers().catch(() => null);
        if (providers) this.#providers[engine] = providers;
      }),
    );
    const warning = this.providers
      .map((provider) => provider.catalogError)
      .filter(Boolean)
      .join(' ');

    if (warning && this.#catalogWarning !== warning) {
      showLimitPopup(this.#clients.doc, warning, {
        force: true,
        context: {
          source: 'catalog',
          catalogProviders: this.providers.filter((item) => item.catalogError).map((item) => item.id),
        },
      });
    }

    this.#catalogWarning = warning;
    return before !== JSON.stringify(this.providers);
  }

  /** The local models changed (installed or deleted). */
  async refreshLocalModels(): Promise<void> {
    const providers = await this.#clients.pluginEngine?.providers();
    if (providers) this.#providers.plugin = providers;
  }

  /** An engine that doesn't answer keeps the list it had. */
  async refreshChats(engine: Engine): Promise<void> {
    const client = engine === 'plugin' ? this.#clients.pluginEngine : this.#clients.bridge;
    const chats = await client?.chats().catch(() => null);
    if (chats) this.#chats[engine] = chats;
  }

  async deleteChat(chatId: string, engine: Engine): Promise<void> {
    const client = engine === 'plugin' ? this.#clients.pluginEngine : this.#clients.bridge;
    await client?.deleteChat(chatId);
    this.#chats[engine] = this.#chats[engine].filter((chat) => chat.id !== chatId);
  }

  /**
   * Copies a chat's text into a new chat on the other engine and gives its id. The original stays
   * in History. Browser-local → Bridge: the copy is labeled local, so a cloud model sees it only
   * after the share card's Yes. Bridge → browser-local: local models may read everything, so
   * nothing is asked.
   */
  async copyChat(chatId: string, target: Engine): Promise<string> {
    const { bridge, pluginEngine } = this.#clients;
    if (!bridge || !pluginEngine) throw new Error(HANDOFF_TEXT.unavailable[target]);

    const [source, copy] = target === 'bridge' ? [pluginEngine, bridge] : [bridge, pluginEngine];
    const state = await source.chat(chatId);
    const created = await copy.importChat(state.chat.title || PANEL_TEXT.untitledChat, handOffMessages(state));
    return created.id;
  }

  engineFor(providerId: string): Engine | null {
    if (this.#providers.plugin.some((provider) => provider.id === providerId)) return 'plugin';
    if (this.#providers.bridge.some((provider) => provider.id === providerId)) return 'bridge';

    return null;
  }

  /** A new tab follows the saved default model, then falls back to browser-local. */
  preferredEngine(): Engine {
    return this.engineFor(this.#defaultProvider()) ?? (this.isReady('plugin') ? 'plugin' : 'bridge');
  }

  /** The pre-unified browser-local provider was named `ollama`; its Qwen id is unambiguous. */
  legacyLocalProvider(providerId: string | undefined, modelId: string | undefined): string | null {
    if (providerId !== 'ollama' || !modelId) return null;

    const local = this.#providers.plugin.find(({ models }) => models.some((model) => model.id === modelId));
    return local?.id ?? null;
  }

  /** A model selected in an unused tab owns its transport before a turn starts. True when the tab moved. */
  routeUnusedTab(tab: Tab): boolean {
    if (tab.chatId) return false;

    const engine = this.engineFor(tab.provider ?? this.#defaultProvider()) ?? this.preferredEngine();
    if (engineOf(tab) === engine) return false;

    routeTab(tab, engine);
    return true;
  }

  /** Fits a tab saved earlier to the engines and chats there are now. */
  adoptTab(tab: Tab): void {
    const provider = this.legacyLocalProvider(tab.provider, tab.model);
    if (provider) Object.assign(tab, { provider } satisfies Partial<Tab>);

    const engine = engineOf(tab);
    const isReady = this.isReady(engine);
    if (!isReady || !this.findChat(tab.chatId, engine)) Object.assign(tab, { chatId: null } satisfies Partial<Tab>);

    const other = engine === 'plugin' ? 'bridge' : 'plugin';
    if (!isReady && this.isReady(other)) routeTab(tab, other);

    this.routeUnusedTab(tab);
  }

  #forget(engine: Engine): void {
    this.#providers[engine] = [];
    this.#chats[engine] = [];
  }
}
