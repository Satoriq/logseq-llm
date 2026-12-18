import { omitUndefined } from '../../../../core/src/shared/objects.ts';
import { ChatView } from '../../chat/chat-view/index.ts';
import type { ViewDeps } from '../../chat/chat-view/index.ts';
import type { CurrentContextPage } from '../../chat/context-chips/index.ts';
import { Inbox } from '../../chat/inbox-view/index.ts';
import type { ActivityDetail, Appearance, BridgeEvent, KeyAction } from '../../contracts/plugin-contracts.ts';
import { applyAppearance } from '../../settings/appearance-settings/index.ts';
import { updateElement, createElement } from '../../shared/dom/element.ts';
import type { ModelChoice } from '../../shared/popup-menu/index.ts';
import { routeTab } from '../../workspace/tab-layout/index.ts';
import type { Tab } from '../../workspace/tab-layout/index.ts';
import { linkTabPanel } from '../tab-strip/index.ts';
import { AppCards } from './app-cards.ts';
import { ConnectionStatus } from './connection-status.ts';
import { engineOf, Engines, showsChat } from './engines.ts';
import type { EngineChat } from './engines.ts';
import { InstructionsEditor } from './instructions-editor.ts';
import { catchPanelKeys } from './panel-keys.ts';
import { createPanelHead } from './panel-head.ts';
import { PANEL_CLASS, PANEL_TEXT, SIDEBAR_TEXT } from './panel-shell-constants.ts';
import { restoreLayout, upgradeSavedProvider } from './saved-layout.ts';
import { Sidebar } from './sidebar.ts';
import { createTab, TabWorkspace } from './tab-workspace.ts';
import type { PanelDeps } from './types.ts';
import { UsageWarning } from './usage-warning.ts';

export type { PanelDeps } from './types.ts';

/**
 * The panel's shell: the top bar, the sidebar with your chats, your instructions, the Inbox, and
 * the tabs and splits. Each tab is a ChatView (chat/chat-view). It depends on nothing
 * Logseq-specific except the EditorPort, so it can be tested in a plain browser page.
 */
export class Panel {
  readonly root: HTMLElement;
  readonly #dependencies: PanelDeps;
  readonly #engines: Engines;
  readonly #connection: ConnectionStatus;
  readonly #sidebar: Sidebar;
  readonly #workspace: TabWorkspace;
  readonly #inbox: Inbox;
  readonly #usage: UsageWarning;
  readonly #appCards: AppCards;
  readonly #listeners = new AbortController();
  #started: Promise<void> = Promise.resolve();
  #page: CurrentContextPage = null;
  /** The Global prompt page, while it's open. */
  #instructions: InstructionsEditor | null = null;

  constructor(root: HTMLElement, dependencies: PanelDeps) {
    const { doc, prefs } = dependencies;
    this.root = root;
    this.#dependencies = dependencies;
    applyAppearance(root, prefs.get().appearance);
    this.#engines = new Engines(dependencies, () => prefs.get().provider);
    this.#connection = new ConnectionStatus(doc, this.#engines);
    this.#workspace = this.#createWorkspace();
    this.#sidebar = this.#createSidebar();
    this.#usage = new UsageWarning(() => this.#workspace.views);
    this.#inbox = this.#createInbox();
    this.#appCards = new AppCards(doc, dependencies.bridge);
    catchPanelKeys({
      panelRoot: root,
      signal: this.#listeners.signal,
      savedKeys: () => prefs.get().keys,
      canRun: () => this.#workspace.isOpen && !this.#instructions,
      run: (action) => this.#runShortcut(action),
      applyCard: () => this.#workspace.focusedView?.applyCard() === true,
    });
    this.#build();
  }

  // ---------- lifecycle ----------

  start(): Promise<void> {
    this.#started = this.#connect();
    return this.#started;
  }

  destroy(): void {
    this.#listeners.abort();
    this.#instructions?.destroy();
    this.#inbox.destroy();
    this.#workspace.destroy();
    this.#appCards.clear();
  }

  focus(): void {
    this.#workspace.focusedView?.focus();
  }

  // ---------- what the plugin tells the panel ----------

  /** The default model changed. A tab that has its own stays as it is. */
  defaultsChanged(): void {
    this.#workspace.followDefaults((tab) => this.#engines.routeUnusedTab(tab));
  }

  /** A global appearance preference applies to open tabs immediately, not on the next reload. */
  inspectorChanged(enabled: boolean): void {
    for (const view of this.#workspace.views) view.root.dataset.inspector = String(enabled);
  }

  refreshApprovals(): void {
    for (const view of this.#workspace.views) view.refreshPrefs();
  }

  activityDetailChanged(detail: ActivityDetail): void {
    for (const view of this.#workspace.views) view.setActivityDetail(detail);
  }

  /** Typography and colours apply to this panel immediately, without changing Logseq itself. */
  appearanceChanged(appearance: Appearance): void {
    applyAppearance(this.root, appearance);
  }

  /** The Inbox changed: an answer also means a new chat for the list. */
  async inboxChanged(): Promise<void> {
    await this.#started;
    await this.#inbox.refresh();
    await this.#engines.refreshChats('bridge');
    this.#sidebar.refresh();
  }

  /** An approval event from a connected app (app/bridge-channels.ts follows those, even with the panel closed). */
  appEvent(event: BridgeEvent): void {
    this.#appCards.draw(event);
  }

  /** Shows a chat, in a new tab if it isn't in one. The list may be older than the chat. */
  async showChat(id: string): Promise<void> {
    await this.#started;
    const engine = this.#engines.findChat(id, 'plugin') ? 'plugin' : 'bridge';

    if (!this.#engines.findChat(id, engine)) {
      await this.#engines.refreshChats(engine);
      this.#sidebar.refresh();
    }

    const title = this.#engines.findChat(id, engine)?.title ?? PANEL_TEXT.untitledChat;
    await this.#workspace.openChat(id, engine, title);
  }

  /** The Bridge's providers changed (an API key was saved or removed): reload the Model menu. */
  async providersChanged(): Promise<void> {
    await this.#reloadBridge();
  }

  /** The local models changed (installed or deleted): menus show the new list. */
  async localModelsChanged(): Promise<void> {
    try {
      await this.#engines.refreshLocalModels();
    } catch (error) {
      this.#connection.showLocalError(error);
      return;
    }

    if (this.#listeners.signal.aborted) return;

    for (const view of this.#workspace.views) view.fillProviders();
  }

  /** Creates a graph-bound native DB chat tab. */
  async openPluginEngineChat(): Promise<void> {
    if (!this.#dependencies.pluginEngine) throw new Error('this build has no Plugin engine chat route');

    await this.#engines.loadLocal();

    if (this.#workspace.isOpen) {
      this.#workspace.newTab({ engine: 'plugin' });
      return;
    }

    this.#connection.hideSetup();
    this.#workspace.openWith(createTab('plugin'));
  }

  /** Called on route changes: the page chip follows the page you're viewing. */
  setCurrentPage(page: CurrentContextPage): void {
    this.#page = page;
    for (const view of this.#workspace.views) view.setPage(page);
  }

  /** Pins blocks (e.g. from the block menu) as context for the next messages, in the tab you're in. */
  pinBlocks(blocks: { uuid: string; title: string }[]): void {
    this.#workspace.focusedView?.pin(blocks);
  }

  // ---------- engines ----------

  async #connect(): Promise<void> {
    const failures = await this.#engines.connect();
    if (this.#listeners.signal.aborted) return;

    if (!this.#engines.isReady('plugin') && !this.#engines.isReady('bridge')) {
      this.#connection.showNoEngine(failures, this.#dependencies.bridge !== null);
      return;
    }

    upgradeSavedProvider(this.#dependencies.prefs, this.#engines);
    this.#connection.showReady(failures);
    this.#workspace.open(restoreLayout(this.#dependencies.prefs.get().layout, this.#engines));
    void this.#inbox.refresh();
  }

  async #reloadBridge(): Promise<void> {
    const { bridge } = this.#dependencies;
    if (!bridge) return;

    try {
      await this.#engines.loadBridge();
      this.#connection.showConnection({ state: 'live', mode: bridge.mode });
      this.defaultsChanged();
      this.#sidebar.refresh();
    } catch (error) {
      this.#connection.showBridgeError(error);
    }
  }

  /** Continues a started chat on the other engine: its text goes into a new chat there, and this tab follows it. */
  async #handOff(tab: Tab, choice: ModelChoice): Promise<void> {
    const engine = this.#engines.engineFor(choice.provider);
    if (!tab.chatId || !engine || engine === engineOf(tab)) return;

    const chatId = await this.#engines.copyChat(tab.chatId, engine);
    Object.assign(tab, { chatId } satisfies Partial<Tab>);
    routeTab(tab, engine, choice);
    await this.#engines.refreshChats(engine);
    this.#workspace.rebuild(tab);
  }

  /** An empty tab can become the model's route without making the user choose an engine first. */
  #chooseRoute(tab: Tab, choice: ModelChoice): void {
    const engine = this.#engines.engineFor(choice.provider);
    if (tab.chatId || !engine) return;

    routeTab(tab, engine, choice);
    this.#workspace.rebuild(tab);
  }

  async #deleteChat({ chat, engine }: EngineChat): Promise<void> {
    try {
      await this.#engines.deleteChat(chat.id, engine);
    } catch (error) {
      this.#connection.warn(SIDEBAR_TEXT.deleteFailed((error as Error).message));
      this.#sidebar.refresh();
      return;
    }

    this.#workspace.closeChat(chat.id, engine);
    const { prefs } = this.#dependencies;
    if (prefs.get().chatId === chat.id) prefs.set({ chatId: null });

    this.#sidebar.refresh();
  }

  // ---------- chats in tabs ----------

  #createView(tab: Tab): ChatView {
    const title = this.#engines.findChat(tab.chatId, engineOf(tab))?.title ?? PANEL_TEXT.newChat;
    const view = new ChatView(tab, title, { services: this.#chatServices(tab), callbacks: this.#chatCallbacks(tab) });
    linkTabPanel(view.root, tab.id);
    view.setPage(this.#page);
    view.fillProviders();
    this.#usage.paint(view);
    this.#paintDraft(view);
    return view;
  }

  /** What every chat gets, whatever its engine. */
  #chatServices(tab: Tab): ViewDeps['services'] {
    const { doc, bridge, bridgeSetup, bridgeProbe, editor, prefs } = this.#dependencies;
    const { bridgeControls, pluginEngine, searchNotes, showsGraph, dictation } = this.#dependencies;
    const engine = engineOf(tab);
    const isLocal = engine === 'plugin';
    return {
      ...(isLocal ? { engine } : {}),
      bridge: (isLocal ? pluginEngine?.asBridgeClient() : undefined) ?? bridge,
      credits: () => this.#usage.hasCredits,
      doc,
      bridgeService: bridge,
      bridgeSetup,
      bridgeProbe,
      editor,
      prefs,
      ...omitUndefined({ bridgeControls, pluginEngine, searchNotes, showsGraph, dictation }),
      providers: () => this.#engines.providers,
      refreshModels: () => this.#engines.refreshModels(),
      routeForProvider: (provider) => this.#engines.engineFor(provider),
    };
  }

  #chatCallbacks(tab: Tab): ViewDeps['callbacks'] {
    const engine = engineOf(tab);
    const isLocal = engine === 'plugin';
    return {
      onChange: () => this.#workspace.refresh(),
      onPrefs: () => {
        for (const view of this.#workspace.views) view.refreshPrefs();
      },
      onBridgeRestart: () => void this.#reloadBridge(),
      onUsage: (usage) => this.#usage.note(usage),
      openRules: () => void this.#openRules(),
      onRouteChoice: (choice) => this.#chooseRoute(tab, choice),
      onHandOff: (choice) => this.#handOff(tab, choice),
      onProviderChange: () => {
        const view = this.#workspace.viewOf(tab);
        if (view) this.#usage.paint(view);
      },
      onFocus: () => this.#workspace.enter(tab),
      onChatCreated: (chat) => {
        this.#engines.addChat(chat, engine);
        this.#sidebar.refresh();
      },
      onConn: (connection) => {
        // The header's connection state is the Bridge's; the browser engine has no connection to lose.
        if (!isLocal) this.#connection.showConnection(connection);
      },
      onError: (error) => {
        if (isLocal) this.#connection.showLocalError(error);
        else this.#connection.showBridgeError(error);
      },
    };
  }

  #paintDraft(view: ChatView): void {
    const job = this.#inbox.draftFor(view.tab.chatId);
    view.setDraft(job, async (decision) => {
      if (job) await this.#inbox.decide(job, decision);
    });
  }

  #paintDrafts(): void {
    for (const view of this.#workspace.views) this.#paintDraft(view);
  }

  // ---------- parts ----------

  #createWorkspace(): TabWorkspace {
    const { doc, pluginEngine, prefs } = this.#dependencies;
    return new TabWorkspace({
      doc,
      panelRoot: this.root,
      createView: (tab) => this.#createView(tab),
      preferredEngine: () => this.#engines.preferredEngine(),
      saveLayout: (layout) => prefs.set({ layout }),
      // Bridge turns keep running after close; a native review card must not outlive its only tab.
      onClosing: (tab) => {
        if (engineOf(tab) === 'plugin' && tab.chatId) {
          void pluginEngine?.cancel(tab.chatId).catch((error: unknown) => this.#connection.showLocalError(error));
        }
      },
      onChange: () => {
        this.#paintDrafts();
        this.#sidebar.refresh();
      },
    });
  }

  #createSidebar(): Sidebar {
    const { doc, editor } = this.#dependencies;
    return new Sidebar({
      doc,
      signal: this.#listeners.signal,
      panelRoot: this.root,
      status: this.#connection.status,
      chats: () => this.#engines.chats,
      stateOf: ({ chat, engine }) => {
        const view = this.#workspace.views.find((candidate) => showsChat(candidate.tab, chat.id, engine));
        const focusedTab = this.#workspace.focusedView?.tab;
        return {
          isShown: focusedTab !== undefined && showsChat(focusedTab, chat.id, engine),
          needsYou: view !== undefined && (view.busy || view.attention),
        };
      },
      onNewChat: () => this.#workspace.newTab(),
      onInstructions: () => void this.#toggleInstructions(),
      onSettings: () => editor.openPluginSettings(),
      onOpenChat: ({ chat, engine }) => void this.#workspace.openChat(chat.id, engine, chat.title),
      onDeleteChat: (item) => void this.#deleteChat(item),
    });
  }

  #createInbox(): Inbox {
    const { doc, bridge, editor, prefs } = this.#dependencies;
    return new Inbox({
      doc,
      bridge: () => bridge,
      editor,
      openChat: (id) => void this.showChat(id),
      onChange: () => this.#paintDrafts(),
      onWarning: (message) => this.#connection.warn(message),
      closed: () => prefs.get().inboxClosed === true,
      setClosed: (inboxClosed) => prefs.set({ inboxClosed }),
    });
  }

  #build(): void {
    const { doc, onClose } = this.#dependencies;
    const head = createPanelHead(doc, {
      alert: this.#connection.alert,
      onToggleSidebar: () => this.#sidebar.toggle(),
      onNewChat: () => this.#workspace.newTab(),
      onClose,
    });
    const main = createElement(doc, 'div', {
      className: PANEL_CLASS.main,
      children: [head, this.#connection.setup, this.#workspace.root, this.#inbox.root, this.#appCards.root],
    });
    this.root.append(this.#sidebar.root, this.#sidebar.scrim, main);
  }

  #runShortcut(action: KeyAction): void {
    switch (action) {
      case 'newChat':
        this.#workspace.newTab();
        this.#sidebar.closeIfNarrow();
        break;
      case 'microphone':
        this.#workspace.focusedView?.toggleMicrophone();
        break;
      case 'closeTab':
        this.#workspace.closeFocused();
        break;
      case 'nextTab':
        this.#workspace.cycle(1);
        break;
      case 'prevTab':
        this.#workspace.cycle(-1);
        break;
    }
  }

  // ---------- your instructions ----------

  async #openRules(): Promise<void> {
    if (!this.#instructions) await this.#toggleInstructions();

    this.#instructions?.showRules();
  }

  /** Opens the editor in place of the chat, or closes it. */
  async #toggleInstructions(): Promise<void> {
    if (this.#instructions) {
      this.#instructions.close();
      return;
    }

    const { doc, bridge, editor } = this.#dependencies;
    const page = new InstructionsEditor({
      doc,
      bridge,
      editor,
      onClosed: () => {
        this.#instructions = null;
        this.#sidebar.markInstructions(false);
        updateElement(this.#workspace.root, { hidden: false });
        this.focus();
      },
    });
    this.#instructions = page;
    this.#sidebar.markInstructions(true);
    updateElement(this.#workspace.root, { hidden: true });
    this.#workspace.root.after(page.root);
    await page.load();
  }
}
