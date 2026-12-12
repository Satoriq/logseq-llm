import { BridgeError } from '../../transport/bridge-client/index';
import type { ConnState } from '../../transport/bridge-client/index';
import { ChangeCards, scrollParent } from '../../chat/approval-cards/index';
import { applyAppearance } from '../../settings/appearance-settings/index';
import { ChatView } from '../../chat/chat-view/index';
import type { ViewDeps } from '../../chat/chat-view/index';
import { icon } from '../../shared/icon-library/index';
import type { IconName } from '../../shared/icon-library/index';
import { Inbox } from '../../chat/inbox-view/index';
import { actionFor, cleanKeys } from '../../settings/keyboard-shortcuts/index';
import { activate, addTab, allTabs, clampRatio, closeTab, createTabLayoutId, groupOf, groups, moveTab, newGroup, parseLayout, setRatio, zoneAt } from '../../workspace/tab-layout/index';
import type { Group, LayoutNode, Split, Tab } from '../../workspace/tab-layout/index';
import { usageText } from '../../shared/usage-summary/index';
import type { Usage } from '../../shared/usage-summary/index';
import { PANEL_VERSION } from '../../metadata/panel-version';
import type { ActivityDetail, Appearance, BridgeEvent, ChatMeta, ProviderInfo } from '../../contracts/plugin-contracts';
import { handOffMessages } from '../chat-handoff.ts';
import type { Drop, PanelDeps } from './types';

export type { PanelDeps } from './types';

/**
 * The panel's shell: the top bar, the sidebar with your chats, your instructions, the Inbox, and the tabs and splits. Each tab is a ChatView (chat/chat-view.ts). Built with createElement/textContent only (see shared/markdown-renderer.ts for the
 * rules). It depends on nothing Logseq-specific except the EditorPort, so it can be tested in a
 * plain browser page.
 */

/** How long a finished card from a connected app stays in view unless dismissed with its ×. */
const APP_CARD_KEPT_MS = 60_000;
/** A press on a tab turns into a drag after this many pixels. */
const DRAG_START_PX = 6;
/** From this width the sidebar sits next to the chats instead of over them (see styles/panel-theme.css). */
const SIDE_STAYS_PX = 640;

export class Panel {
  readonly root: HTMLElement;
  #dependencies: PanelDeps;
  #doc: Document;
  #els!: {
    status: HTMLElement;
    alert: HTMLElement;
    side: HTMLElement;
    chatList: HTMLElement;
    search: HTMLInputElement;
    setup: HTMLElement;
    area: HTMLElement;
    apps: HTMLElement;
    instrBtn: HTMLButtonElement;
  };
  #providers: ProviderInfo[] = [];
  #bridgeVersion = '?';
  /** Kept here so every open composer reports the same bridge state. */
  #connection: ConnState = { state: 'connecting', mode: 'direct' };
  #chats: ChatMeta[] = [];
  /** These are deliberately separate from Bridge chats, even though both use UUIDs. */
  #pluginEngineChats: ChatMeta[] = [];
  #pluginEngineProviders: ProviderInfo[] = [];
  #inbox: Inbox;
  #usage: Usage | null = null;
  /** The banner you closed: it comes back when there's something new to say. */
  #usageClosed = '';
  #layout: LayoutNode | null = null;
  #views = new Map<string, ChatView>();
  /** The tab you were last in: new tabs and pinned blocks go there. */
  #focusTab: string | null = null;
  #strips = new Map<string, HTMLElement>();
  #savedLayout = '';
  #started: Promise<void> = Promise.resolve();
  #page: { uuid: string; title: string; kind: 'page' | 'block' } | null = null;
  /** The full name of a cropped tab. It is attached to the panel, not the scrollable tab strip. */
  #tabHover: { tip: HTMLElement; tab: HTMLElement } | null = null;
  /** Cards from connected apps, in their own place: they belong to no chat. */
  #appChanges: ChangeCards;
  /** The open instructions editor, if any. */
  #instr: { root: HTMLElement; close: (force?: boolean) => void; showRules: () => void } | null = null;

  constructor(root: HTMLElement, dependencies: PanelDeps) {
    this.root = root;
    this.#dependencies = dependencies;
    this.#doc = dependencies.doc;
    applyAppearance(this.root, dependencies.prefs.get().appearance);
    this.#appChanges = new ChangeCards({
      doc: dependencies.doc,
      bridge: () => this.#dependencies.bridge,
      onChange: () => {
        this.#els.apps.scrollTop = this.#els.apps.scrollHeight;
      },
      applyAllHint: 'Apply this and any further changes from this app, until it goes quiet for 2 minutes (10 minutes at most)',
      dismissFinished: true,
    });
    this.#inbox = new Inbox({
      doc: dependencies.doc,
      bridge: () => this.#dependencies.bridge,
      editor: dependencies.editor,
      openChat: (id) => void this.showChat(id),
      onChange: () => {
        for (const view of this.#views.values()) this.#paintDraft(view);
      },
      closed: () => dependencies.prefs.get().inboxClosed === true,
      setClosed: (closed) => dependencies.prefs.set({ inboxClosed: closed }),
    });
    this.#build();
  }

  // ---------- DOM helpers ----------

  #h<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    const element = this.#doc.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  #button(className: string, text: string, title: string, onClick: () => void): HTMLButtonElement {
    const button = this.#h('button', className, text);
    button.type = 'button';
    button.title = title;
    button.addEventListener('click', (event) => {
      event.preventDefault();
      onClick();
    });
    return button;
  }

  #iconButton(className: string, name: IconName, title: string, onClick: () => void): HTMLButtonElement {
    const button = this.#button(className, '', title, onClick);
    button.setAttribute('aria-label', title);
    button.appendChild(icon(this.#doc, name, 18));
    return button;
  }

  /** A row in the sidebar. */
  #nav(name: IconName, label: string, title: string, onClick: () => void): HTMLButtonElement {
    const button = this.#button('lsai-nav', '', title, onClick);
    button.append(icon(this.#doc, name, 18), this.#h('span', undefined, label));
    return button;
  }

  #build(): void {
    const head = this.#h('div', 'lsai-head');
    const alert = this.#h('div', 'lsai-status lsai-alert');
    const newChatButton = this.#iconButton('lsai-icon lsai-head-new', 'plus', 'New chat', () => {
      if (this.#layout) this.#newTab(this.#focusGroup(this.#layout).id);
    });
    head.append(
      this.#iconButton('lsai-icon lsai-side-toggle', 'sidebar', 'Show or hide your chats', () => this.#toggleSide()),
      newChatButton,
      alert,
      this.#iconButton('lsai-icon lsai-close', 'close', 'Close the panel', () => this.#dependencies.onClose()),
    );

    const side = this.#h('div', 'lsai-side');
    side.hidden = true;
    const newChat = this.#nav('plus', 'New', 'New chat in a new tab', () => {
      if (this.#layout) this.#newTab(this.#focusGroup(this.#layout).id);
      this.#closeSide();
    });
    newChat.classList.add('lsai-nav-new');
    const searchRow = this.#h('label', 'lsai-nav lsai-search');
    const search = this.#h('input', 'lsai-search-input');
    search.type = 'search';
    search.placeholder = 'Search';
    search.setAttribute('aria-label', 'Search your chats');
    search.addEventListener('input', () => this.#fillChats());
    searchRow.append(icon(this.#doc, 'search', 18), search);
    const instrBtn = this.#nav('customize', 'Global prompt', 'What the AI should know in every chat', () => {
      void this.#toggleInstructions();
      this.#closeSide();
    });
    const chatList = this.#h('div', 'lsai-side-list');
    const sideFoot = this.#h('div', 'lsai-side-foot');
    const status = this.#h('div', 'lsai-status', 'Connecting…');
    sideFoot.append(status, this.#iconButton('lsai-icon', 'settings', 'Plugin settings: models and keyboard', () => this.#dependencies.editor.openPluginSettings()));
    side.append(newChat, searchRow, instrBtn, this.#h('div', 'lsai-side-title', 'Chats'), chatList, sideFoot);
    const scrim = this.#h('div', 'lsai-scrim');
    scrim.addEventListener('click', () => this.#closeSide());

    const setup = this.#h('div', 'lsai-setup-wrap');
    setup.hidden = true;
    const area = this.#h('div', 'lsai-area');
    const apps = this.#h('div', 'lsai-apps');

    // A click anywhere in here keeps the focus here, or the shortcuts below would miss it. For ⌘Q
    // that matters: what the panel doesn't take, the app menu does, and it quits Logseq.
    this.root.tabIndex = -1;
    this.root.addEventListener('keydown', (event) => this.#shortcut(event), true);

    // ⌘↩ answers a waiting card, before the chat input takes it for Send.
    this.root.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || !this.#focused()?.applyCard()) return;
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );

    // Typing in the panel must not trigger Logseq's keyboard shortcuts.
    for (const type of ['keydown', 'keyup', 'keypress'] as const) {
      this.root.addEventListener(type, (event) => event.stopPropagation());
    }

    const main = this.#h('div', 'lsai-main');
    main.append(head, setup, area, this.#inbox.root, apps);
    this.root.append(side, scrim, main);
    this.#els = { status, alert, side, chatList, search, setup, area, apps, instrBtn };
  }

  #paintDraft(view: ChatView): void {
    const job = this.#inbox.draftFor(view.tab.chatId);
    view.setDraft(job, async (decision) => {
      if (job) await this.#inbox.decide(job, decision);
    });
  }

  /** By the percent: closing it at 93% shouldn't hide 99%. */
  #usageKey(usage: Usage): string {
    return `${usage.status} ${usage.window ?? ''} ${Math.floor((usage.used ?? 0) * 20)}`;
  }

  /** Your plan's limit: above the box, in every tab, rather than a line in every reply. */
  #paintUsage(view: ChatView): void {
    const usage = this.#usage;
    const closed = view.selectedProvider !== 'claude' || !usage || this.#usageKey(usage) === this.#usageClosed;
    view.setBanner(closed ? null : usageText(usage), () => {
      if (usage) this.#usageClosed = this.#usageKey(usage);
      for (const openView of this.#views.values()) this.#paintUsage(openView);
    });
  }

  #shortcut(event: KeyboardEvent): void {
    const target = event.target as HTMLElement;
    const action = actionFor(event, cleanKeys(this.#dependencies.prefs.get().keys));
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    // Claimed either way, so ⌘Q in a settings window doesn't quit Logseq, but that's no time to change tabs.
    const layout = this.#layout;
    if (!layout || target.closest('.lsai-modal-wrap') || this.#instr) return;
    if (action === 'newChat') {
      this.#newTab(this.#focusGroup(layout).id);
      this.#closeSide();
      return;
    }
    if (action === 'closeTab') {
      if (this.#focusTab) this.#closeTab(this.#focusTab);
      this.focus();
      return;
    }
    const tabs = allTabs(layout);
    const activeIndex = tabs.findIndex((tab) => tab.id === this.#focusTab);
    const next = tabs[(activeIndex + (action === 'nextTab' ? 1 : tabs.length - 1)) % tabs.length];
    if (next) this.#showTab(next.id);
  }

  #toggleSide(): void {
    this.#els.side.hidden = !this.#els.side.hidden;
    if (!this.#els.side.hidden) this.#els.search.focus();
  }

  /** Beside a wide panel it can stay; over a narrow one it would cover what you just opened. */
  #closeSide(): void {
    if (this.root.getBoundingClientRect().width < SIDE_STAYS_PX) this.#els.side.hidden = true;
  }

  // ---------- your instructions ----------

  async #openRules(): Promise<void> {
    if (!this.#instr) await this.#toggleInstructions();
    this.#instr?.showRules();
  }

  /** Opens the editor in place of the chat, or closes it. */
  async #toggleInstructions(): Promise<void> {
    if (this.#instr) {
      this.#instr.close();
      return;
    }
    const bridge = this.#dependencies.bridge;
    const root = this.#h('div', 'lsai-instr');
    const title = this.#h('div', 'lsai-instr-head');
    const back = this.#button('lsai-btn2 lsai-instr-back', 'Back to chat', 'Close Global prompt (Esc)', () => done());
    title.append(this.#h('strong', undefined, 'Global prompt'), this.#h('span', 'lsai-hint', 'kept on this Mac · every chat'), back);
    const help = this.#h(
      'div',
      'lsai-instr-help',
      'Tell the AI how to work for you: language, tone and length of answers, what you do, how your notes are organized. ' +
        'Used from your next message, in every chat. Privacy rules and approvals always stay on.',
    );
    const memory = this.#h('div', 'lsai-instr-help');
    memory.hidden = true;
    const text = this.#h('textarea', 'lsai-input lsai-instr-text');
    text.rows = 12;
    text.spellcheck = true;
    text.placeholder =
      'For example:\n- Answer in Ukrainian, short and to the point.\n- I am a product manager; projects are pages tagged #project.\n' +
      '- Put summaries at the top of a page, as bullet points.\n- Ask before rewriting more than a few blocks.';
    const count = this.#h('span', 'lsai-hint');
    const builtIn = this.#h('details', 'lsai-instr-builtin');
    const rulesTitle = this.#h('summary', undefined, 'Built-in rules');
    const rulesHelp = this.#h(
      'div',
      'lsai-instr-help',
      'What the AI is told first in every chat. Privacy filtering, approvals and marking notes as data are in the code, so they stay on whatever this says. ' +
        'The Safety lines are a second layer against notes that try to give the AI orders, so think twice before removing them.',
    );
    const rulesText = this.#h('textarea', 'lsai-input lsai-instr-text lsai-rules-text');
    rulesText.rows = 16;
    rulesText.spellcheck = false;
    const rulesState = this.#h('span', 'lsai-hint');
    const rulesReset = this.#button('lsai-btn2 lsai-rules-reset', 'Back to the default', 'Use the rules that came with this version', () => void doSaveRules(null));
    const rulesSave = this.#button('lsai-primary lsai-rules-save', 'Save rules', 'Save (⌘S)', () => void doSaveRules(rulesText.value));
    const rulesActions = this.#h('div', 'lsai-actions');
    rulesActions.append(rulesState, rulesReset, rulesSave);
    builtIn.append(rulesTitle, rulesHelp, rulesText, rulesActions);
    const state = this.#h('span', 'lsai-hint');
    const close = this.#button('lsai-btn2', 'Close', 'Close (Esc)', () => done());
    const save = this.#button('lsai-primary', 'Save', 'Save (⌘S or ⌘Enter)', () => void doSave());
    const actions = this.#h('div', 'lsai-actions');
    actions.append(state, close, save);
    const countRow = this.#h('div', 'lsai-instr-count');
    countRow.appendChild(count);
    root.append(title, help, memory, text, countRow, actions, builtIn);

    let saved = '';
    let savedRules = '';
    let rulesEdited = false;
    let maxRules = 20_000;
    let max = 8000;
    let loaded = false;
    let warnedDirty = false;
    const refresh = (): void => {
      const instructionLength = text.value.trim().length;
      count.textContent = `${instructionLength} / ${max}`;
      count.classList.toggle('lsai-bad', instructionLength > max);
      save.disabled = !loaded || instructionLength > max || text.value.trim() === saved;
    };
    const showRules = (rules: string, edited: boolean): void => {
      savedRules = rules;
      rulesEdited = edited;
      rulesText.value = rules;
      rulesTitle.textContent = `Built-in rules${edited ? ' (edited)' : ''}`;
    };
    const refreshRules = (): void => {
      const now = rulesText.value.trim();
      rulesSave.disabled = !loaded || now === '' || now.length > maxRules || now === savedRules;
      rulesReset.disabled = !loaded || !rulesEdited;
    };
    const doSaveRules = async (value: string | null): Promise<void> => {
      if (!bridge) return;
      rulesSave.disabled = true;
      rulesReset.disabled = true;
      rulesState.className = 'lsai-hint';
      rulesState.textContent = 'Saving…';
      try {
        const savedRules = await bridge.saveRules(value);
        showRules(savedRules.rules, savedRules.rulesEdited);
        rulesState.textContent = savedRules.rulesEdited ? 'Saved. Used from your next message.' : 'Back to the default. Used from your next message.';
        rulesState.className = 'lsai-hint lsai-good';
      } catch (error) {
        rulesState.textContent = `Not saved: ${(error as Error).message}`;
        rulesState.className = 'lsai-hint lsai-bad';
      }
      refreshRules();
    };
    const done = (force = false): void => {
      const dirty = text.value.trim() !== saved || rulesText.value.trim() !== savedRules;
      if (!force && loaded && dirty && !warnedDirty) {
        warnedDirty = true;
        state.textContent = 'Not saved. Close again to discard.';
        state.className = 'lsai-hint lsai-bad';
        return;
      }
      root.remove();
      this.#instr = null;
      this.#els.instrBtn.classList.remove('lsai-on');
      this.#els.area.hidden = false;
      this.focus();
    };
    const doSave = async (): Promise<void> => {
      if (!bridge || save.disabled) return;
      save.disabled = true;
      state.className = 'lsai-hint';
      state.textContent = 'Saving…';
      try {
        const savedInstructions = await bridge.saveInstructions(text.value);
        saved = savedInstructions.text;
        text.value = savedInstructions.text;
        warnedDirty = false;
        state.textContent = savedInstructions.text === '' ? 'Cleared. The AI uses only the built-in rules.' : 'Saved. Used from your next message.';
        state.className = 'lsai-hint lsai-good';
      } catch (error) {
        state.textContent = `Not saved: ${(error as Error).message}`;
        state.className = 'lsai-hint lsai-bad';
      }
      refresh();
    };
    text.addEventListener('input', () => {
      warnedDirty = false;
      if (state.textContent?.startsWith('Not saved.')) state.textContent = '';
      refresh();
    });
    rulesText.addEventListener('input', () => {
      warnedDirty = false;
      rulesState.textContent = '';
      refreshRules();
    });
    rulesText.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 's') {
        event.preventDefault();
        if (!rulesSave.disabled) void doSaveRules(rulesText.value);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        done();
      }
    });
    // Keep a trackpad/mouse-wheel gesture over the long rules editor inside it.
    // Without this, Logseq can consume the gesture at the panel level first.
    rulesText.addEventListener('wheel', (event) => event.stopPropagation());
    text.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && (event.key === 's' || event.key === 'Enter')) {
        event.preventDefault();
        void doSave();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        done();
      }
    });

    this.#instr = {
      root,
      close: done,
      showRules: () => {
        builtIn.open = true;
        // Only the editor scrolls, never Logseq's layout around the panel.
        const scroller = scrollParent(builtIn);
        if (scroller) scroller.scrollTop += builtIn.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        rulesText.focus({ preventScroll: true });
      },
    };
    this.#els.instrBtn.classList.add('lsai-on');
    this.#els.area.hidden = true;
    this.#els.area.after(root);
    text.disabled = true;
    state.textContent = 'Loading…';
    refresh();
    if (!bridge) {
      state.textContent = 'Connect the bridge first (see the setup notes).';
      state.className = 'lsai-hint lsai-bad';
      return;
    }
    try {
      const instructionState = await bridge.instructions();
      saved = instructionState.text;
      max = instructionState.maxChars;
      text.value = instructionState.text;
      maxRules = instructionState.maxRules;
      showRules(instructionState.rules, instructionState.rulesEdited);
      if (instructionState.memoryPage) {
        const page = instructionState.memoryPage;
        memory.append(
          this.#h('span', undefined, `Memory: Claude keeps what it learns about you on the page "${page}" (you approve each change). `),
          this.#button('lsai-linkbtn', 'Open it', `Open "${page}" in Logseq`, () => this.#dependencies.editor.openPage(page)),
        );
        memory.hidden = false;
      }
      loaded = true;
      text.disabled = false;
      state.textContent = instructionState.updatedAt ? `Last saved ${new Date(instructionState.updatedAt).toLocaleString()}` : '';
      refreshRules();
      text.focus();
    } catch (error) {
      const bridgeIsOutdated = error instanceof BridgeError && error.status === 404;
      state.textContent = bridgeIsOutdated ? 'This bridge is too old for instructions: update it (bridge 0.7.0 or newer) and restart it.' : `Could not load: ${(error as Error).message}`;
      state.className = 'lsai-hint lsai-bad';
    }
    refresh();
  }

  // ---------- lifecycle ----------

  start(): Promise<void> {
    this.#started = this.#begin();
    return this.#started;
  }

  async #begin(): Promise<void> {
    const client = this.#dependencies.pluginEngine;
    let nativeError: unknown = null;
    let bridgeError: unknown = null;
    if (client) {
      try {
        await client.prepare();
        [this.#pluginEngineProviders, this.#pluginEngineChats] = await Promise.all([client.providers(), client.chats()]);
      } catch (error) {
        nativeError = error;
        this.#pluginEngineProviders = [];
        this.#pluginEngineChats = [];
      }
    }

    const bridge = this.#dependencies.bridge;
    if (bridge) {
      try {
        const [health, providers, chats] = await Promise.all([bridge.health(), bridge.providers(), bridge.chats()]);
        this.#bridgeVersion = health.version ?? '?';
        this.#providers = providers;
        this.#chats = chats;
        this.#connection = { state: 'live', mode: bridge.mode };
      } catch (error) {
        bridgeError = error;
        this.#providers = [];
        this.#chats = [];
      }
    }

    const nativeAvailable = this.#pluginEngineProviders.some((provider) => provider.models.length > 0);
    const bridgeAvailable = this.#providers.some((provider) => provider.models.length > 0);
    if (!nativeAvailable && !bridgeAvailable) {
      const nativeMessage = nativeError instanceof Error && nativeError.message.trim() !== '' ? nativeError.message.trim() : 'Open a Logseq DB graph to use browser-local models.';
      if (bridgeError) {
        const bridgeMessage = bridgeError instanceof Error && bridgeError.message.trim() !== '' ? bridgeError.message.trim() : 'Bridge did not answer.';
        this.#setup('No chat engine is ready', [nativeMessage, bridgeMessage, 'Open Engine controls to repair or reconnect an engine.']);
      } else if (!bridge) {
        this.#setup('No chat engine is ready', [nativeMessage, 'Add a Bridge token in Plugin Settings to also use Claude Code, Codex, or Ollama.']);
      } else {
        this.#setup('No chat engine is ready', [nativeMessage]);
      }
      return;
    }

    // Older native builds used the Bridge Ollama id for their browser-local
    // Qwen route. Upgrade that exact persisted model pick before Bridge's real
    // Ollama provider gets a chance to interpret it.
    const oldPreferences = this.#dependencies.prefs.get();
    const upgradedProvider = this.#legacyNativeProvider(oldPreferences.provider, oldPreferences.model);
    if (upgradedProvider) this.#dependencies.prefs.set({ provider: upgradedProvider });
    const preferences = this.#dependencies.prefs.get();
    const initialRoute = this.#preferredRoute();
    const layout = (preferences.layout ? parseLayout(preferences.layout) : null) ?? newGroup(createTabLayoutId(), {
      id: createTabLayoutId(),
      chatId: null,
      ...(initialRoute === 'plugin' ? { engine: 'plugin' as const } : {}),
    });
    const knownPluginChatIds = new Set(this.#pluginEngineChats.map((chat) => chat.id));
    const knownBridgeChatIds = new Set(this.#chats.map((chat) => chat.id));
    for (const tab of allTabs(layout)) {
      const legacyProvider = this.#legacyNativeProvider(tab.provider, tab.model);
      if (legacyProvider) tab.provider = legacyProvider;
      if (tab.engine === 'plugin') {
        if (!nativeAvailable) {
          tab.chatId = null;
          if (bridgeAvailable) delete tab.engine;
        } else if (tab.chatId && !knownPluginChatIds.has(tab.chatId)) tab.chatId = null;
      } else if (!bridgeAvailable) {
        tab.chatId = null;
        if (nativeAvailable) tab.engine = 'plugin';
      } else if (tab.chatId && !knownBridgeChatIds.has(tab.chatId)) tab.chatId = null;
      if (!tab.chatId) this.#syncUnusedTabRoute(tab);
    }
    this.#els.alert.textContent = bridgeError && nativeAvailable ? 'Bridge unavailable; browser-local models are still ready.' : '';
    this.#els.status.textContent = bridgeAvailable && nativeAvailable
      ? `Ready · panel ${PANEL_VERSION} · browser-local + Bridge`
      : bridgeAvailable
        ? `Connected · panel ${PANEL_VERSION} · bridge ${this.#bridgeVersion}`
        : `Ready · panel ${PANEL_VERSION} · browser-local models`;
    this.#els.status.className = 'lsai-status lsai-good';
    this.#fillChats();
    this.#layout = layout;
    this.#focusTab = groups(layout)[0]?.active ?? null;
    this.#render();
    void this.#inbox.refresh();
  }

  /** The default model changed. A tab that has its own stays as it is. */
  defaultsChanged(): void {
    let routeChanged = false;
    if (this.#layout) {
      for (const tab of allTabs(this.#layout)) {
        if (tab.chatId || tab.provider !== undefined) continue;
        if (!this.#syncUnusedTabRoute(tab)) continue;
        this.#views.get(tab.id)?.destroy();
        this.#views.delete(tab.id);
        routeChanged = true;
      }
    }
    if (routeChanged) {
      this.#render();
      this.#save();
      return;
    }
    for (const view of this.#views.values()) view.fillProviders();
  }

  /** A global appearance preference applies to open tabs immediately, not on the next reload. */
  activityDetailChanged(detail: ActivityDetail): void {
    for (const view of this.#views.values()) view.setActivityDetail(detail);
  }

  /** Typography and colours apply to this panel immediately, without changing Logseq itself. */
  appearanceChanged(appearance: Appearance): void {
    applyAppearance(this.root, appearance);
  }

  /** The Inbox changed: an answer also means a new chat for the list. */
  async inboxChanged(): Promise<void> {
    await this.#started;
    await this.#inbox.refresh();
    const chats = await this.#dependencies.bridge?.chats().catch(() => null);
    if (chats) {
      this.#chats = chats;
      this.#fillChats();
    }
  }

  destroy(): void {
    for (const view of this.#views.values()) view.destroy();
    this.#views.clear();
    this.#appChanges.clear();
  }

  /** An approval event from a connected app (app/bridge-channels.ts follows those, even with the panel closed). */
  appEvent(event: BridgeEvent): void {
    this.#appChanges.onEvent(event, () => this.#els.apps);
    // These cards belong to no chat, so a finished one leaves. One from the backlog goes at once.
    if (event.type === 'approval.resolved') {
      const approvalId = String(event.data.id);
      setTimeout(() => this.#appChanges.drop(approvalId), Date.now() - event.ts > APP_CARD_KEPT_MS ? 0 : APP_CARD_KEPT_MS);
    }
  }

  focus(): void {
    this.#focused()?.focus();
  }

  /** Shows a chat, in a new tab if it isn't in one. The list may be older than the chat. */
  async showChat(id: string): Promise<void> {
    await this.#started;
    if (this.#pluginEngineChats.some((chat) => chat.id === id)) return this.#openChat(id, 'plugin');
    if (!this.#chats.some((chat) => chat.id === id)) {
      this.#chats = (await this.#dependencies.bridge?.chats().catch(() => null)) ?? this.#chats;
      this.#fillChats();
    }
    await this.#openChat(id, 'bridge');
  }

  /** The local models changed (installed or deleted): menus show the new list. */
  /** The Bridge's providers changed (an API key was saved or removed): reload the Model menu. */
  async providersChanged(): Promise<void> {
    await this.#refreshVersion();
  }

  async localModelsChanged(): Promise<void> {
    const client = this.#dependencies.pluginEngine;
    if (!client) return;
    this.#pluginEngineProviders = await client.providers().catch(() => this.#pluginEngineProviders);
    for (const view of this.#views.values()) view.fillProviders();
  }

  /** Creates a graph-bound native DB chat tab. */
  async openPluginEngineChat(): Promise<void> {
    const client = this.#dependencies.pluginEngine;
    if (!client) throw new Error('this build has no Plugin engine chat route');
    await client.prepare();
    this.#pluginEngineProviders = await client.providers();
    this.#pluginEngineChats = await client.chats();
    if (!this.#layout) {
      const tab: Tab = { id: createTabLayoutId(), chatId: null, engine: 'plugin' };
      this.#focusTab = tab.id;
      this.#layout = newGroup(createTabLayoutId(), tab);
      this.#els.setup.hidden = true;
      this.#render();
      this.#save();
      this.#views.get(tab.id)?.focus();
      return;
    }
    this.#newTab(this.#focusGroup(this.#layout).id, null, 'plugin');
  }

  /** Called on route changes: the page chip follows the page you're viewing. */
  setCurrentPage(page: { uuid: string; title: string; kind: 'page' | 'block' } | null): void {
    this.#page = page;
    for (const view of this.#views.values()) view.setPage(page);
  }

  /** Pins blocks (e.g. from the block menu) as context for the next messages, in the tab you're in. */
  pinBlocks(blocks: { uuid: string; title: string }[]): void {
    this.#focused()?.pin(blocks);
  }

  // ---------- setup / errors ----------

  #setup(title: string, lines: string[]): void {
    this.#els.status.textContent = title;
    this.#els.status.className = 'lsai-status lsai-bad';
    this.#els.alert.textContent = title;
    const box = this.#h('div', 'lsai-setup');
    box.appendChild(this.#h('strong', undefined, title));
    for (const line of lines) box.appendChild(this.#h('div', 'lsai-mono', line));
    this.#els.setup.replaceChildren(box);
    this.#els.setup.hidden = false;
  }

  #connError(error: unknown): void {
    const bridgeError = error instanceof BridgeError ? error : new BridgeError(0, String((error as Error)?.message ?? error));
    this.#connection = { state: 'retrying', mode: this.#dependencies.bridge?.mode ?? 'direct', error: bridgeError.message };
    for (const view of this.#views.values()) view.setConnection(this.#connection);
    if (this.#layout) for (const tab of allTabs(this.#layout)) if (tab.engine === 'plugin') this.#views.get(tab.id)?.setConnection({ state: 'live', mode: 'direct' });
    const origin = (() => {
      try {
        return globalThis.location.origin;
      } catch {
        return '?';
      }
    })();
    if (this.#pluginEngineProviders.some((provider) => provider.models.length > 0)) {
      this.#els.alert.textContent = `Bridge unavailable: ${bridgeError.message}`;
      this.#els.status.textContent = `Ready · panel ${PANEL_VERSION} · browser-local models`;
      this.#els.status.className = 'lsai-status lsai-good';
      return;
    }
    if (bridgeError.status === 401) {
      this.#setup('The bridge rejected the token', ['Open Bridge controls to confirm that the Bridge is running. If you need the token again, its repair command prints it without deleting local data.', 'Paste the token into the plugin settings again.']);
    } else if (bridgeError.status === 403) {
      this.#setup('The bridge refused this connection', [
        bridgeError.message,
        `This plugin's origin is: ${origin}`,
        'If that is not in "allowedOrigins" in the bridge config.json, add it and restart the bridge.',
      ]);
    } else {
      this.#setup('Cannot reach the bridge', [bridgeError.message, 'Open Bridge controls for the install or repair command for this operating system.']);
    }
  }

  #nativeError(error: unknown): void {
    const message = error instanceof Error && error.message.trim() !== '' ? error.message.trim() : 'The native DB runtime could not complete this request.';
    this.#connection = { state: 'retrying', mode: 'direct', error: message };
    this.#els.status.textContent = `Native DB runtime: ${message}`;
    this.#els.status.className = 'lsai-status lsai-bad';
    this.#els.alert.textContent = `Native DB runtime: ${message}`;
  }

  async #refreshVersion(): Promise<void> {
    const bridge = this.#dependencies.bridge;
    if (!bridge) return;
    try {
      const [health, providers, chats] = await Promise.all([bridge.health(), bridge.providers(), bridge.chats()]);
      this.#bridgeVersion = health.version ?? '?';
      this.#providers = providers;
      this.#chats = chats;
      let routeChanged = false;
      if (this.#layout) {
        for (const tab of allTabs(this.#layout)) {
          if (tab.chatId || tab.provider !== undefined) continue;
          if (!this.#syncUnusedTabRoute(tab)) continue;
          this.#views.get(tab.id)?.destroy();
          this.#views.delete(tab.id);
          routeChanged = true;
        }
      }
      this.#conn({ state: 'live', mode: bridge.mode });
      if (routeChanged) this.#render();
      else for (const view of this.#views.values()) view.fillProviders();
      this.#fillChats();
    } catch (error) {
      this.#connError(error);
    }
  }

  #conn(connection: ConnState): void {
    this.#connection = connection;
    for (const view of this.#views.values()) view.setConnection(connection);
    if (this.#layout) for (const tab of allTabs(this.#layout)) if (tab.engine === 'plugin') this.#views.get(tab.id)?.setConnection({ state: 'live', mode: 'direct' });
    const statusElement = this.#els.status;
    this.#els.alert.textContent = connection.state === 'retrying' ? `Reconnecting… ${connection.error ?? ''}` : '';
    if (connection.state === 'live') {
      this.#els.setup.hidden = true;
      statusElement.textContent = this.#pluginEngineProviders.some((provider) => provider.models.length > 0)
        ? `Ready · panel ${PANEL_VERSION} · browser-local + Bridge`
        : `Connected${connection.mode === 'proxy' ? ' (via Logseq)' : ''} · panel ${PANEL_VERSION} · bridge ${this.#bridgeVersion}`;
      statusElement.className = 'lsai-status lsai-good';
    } else if (connection.state === 'retrying') {
      statusElement.textContent = `Reconnecting… ${connection.error ?? ''}`;
      statusElement.className = 'lsai-status lsai-bad';
    } else {
      statusElement.textContent = 'Connecting…';
      statusElement.className = 'lsai-status';
    }
  }

  /** Your chats in the sidebar. A dot: a reply is running, or something waits for you. */
  #fillChats(): void {
    const needle = this.#els.search.value.trim().toLowerCase();
    const views = [...this.#views.values()];
    const rows = [...this.#pluginEngineChats.map((chat) => ({ chat, engine: 'plugin' as const })), ...this.#chats.map((chat) => ({ chat, engine: 'bridge' as const }))]
      .filter(({ chat }) => chat.title.toLowerCase().includes(needle))
      .map(({ chat, engine }) => {
        const view = views.find((candidateView) => candidateView.tab.chatId === chat.id && (candidateView.tab.engine === 'plugin') === (engine === 'plugin'));
        const shown = this.#focused()?.tab.chatId === chat.id && (this.#focused()?.tab.engine === 'plugin') === (engine === 'plugin');
        const label = chat.title;
        const row = this.#nav('chat', label, label, () => {
          void this.#openChat(chat.id, engine);
          this.#closeSide();
        });
        row.setAttribute('aria-label', label);
        row.classList.add('lsai-chat-row');
        if (shown) row.classList.add('lsai-on');
        if (view?.busy || view?.attention) row.appendChild(this.#h('span', 'lsai-dot'));
        const line = this.#h('div', 'lsai-chat-line');
        line.append(row, this.#iconButton('lsai-chat-bin', 'trash', 'Delete this chat', () => this.#askDelete(chat, engine, line)));
        return line;
      });
    this.#els.chatList.replaceChildren(...rows);
  }

  /** It can't be undone, so the bin asks once, in place. */
  #askDelete(chat: ChatMeta, engine: 'bridge' | 'plugin', line: HTMLElement): void {
    const no = this.#button('lsai-chat-keep', 'Keep', 'Keep this chat', () => this.#fillChats());
    const yes = this.#button('lsai-chat-delete', 'Delete', 'Delete this chat and its history', () => void this.#deleteChat(chat.id, engine));
    line.classList.add('lsai-asking');
    line.replaceChildren(this.#h('span', 'lsai-chat-ask', chat.saved ? `Delete? The page "${chat.saved.page}" stays.` : 'Delete for good?'), no, yes);
    no.focus();
  }

  async #deleteChat(chatId: string, engine: 'bridge' | 'plugin' = 'bridge'): Promise<void> {
    try {
      if (engine === 'plugin') await this.#dependencies.pluginEngine?.deleteChat(chatId);
      else await this.#dependencies.bridge?.deleteChat(chatId);
    } catch (error) {
      this.#els.alert.textContent = `This chat wasn't deleted: ${(error as Error).message}`;
      this.#fillChats();
      return;
    }
    if (this.#layout) for (const tab of allTabs(this.#layout)) if (tab.chatId === chatId && (tab.engine === 'plugin') === (engine === 'plugin')) this.#closeTab(tab.id);
    if (this.#dependencies.prefs.get().chatId === chatId) this.#dependencies.prefs.set({ chatId: null });
    if (engine === 'plugin') this.#pluginEngineChats = this.#pluginEngineChats.filter((chat) => chat.id !== chatId);
    else this.#chats = this.#chats.filter((chat) => chat.id !== chatId);
    this.#fillChats();
  }

  // ---------- tabs and splits ----------

  #focused(): ChatView | null {
    return this.#focusTab ? (this.#views.get(this.#focusTab) ?? null) : null;
  }

  /** One menu, grouped by engine. Picking the other engine in a started chat continues it there. */
  #providersForTab(_tab: Tab): ProviderInfo[] {
    return [...this.#pluginEngineProviders, ...this.#providers];
  }

  /**
   * Continues a started chat on the other engine: its text goes into a new
   * chat there, and this tab follows it. The original stays in History.
   * Browser-local → Bridge: the copy is labeled local, so a cloud model sees
   * it only after the share card's Yes. Bridge → browser-local: local models
   * may read everything, so nothing is asked.
   */
  async #handOff(tab: Tab, choice: { provider: string; model: string }): Promise<void> {
    const route = this.#routeForProvider(choice.provider);
    const from = tab.engine === 'plugin' ? 'plugin' : 'bridge';
    const chatId = tab.chatId;
    if (!chatId || !route || route === from) return;
    const bridge = this.#dependencies.bridge;
    const local = this.#dependencies.pluginEngine;
    if (!bridge || !local) throw new Error(route === 'bridge' ? 'the Bridge is not set up' : 'browser-local models are unavailable');
    const source = from === 'plugin' ? await local.chat(chatId) : await bridge.chat(chatId);
    const messages = handOffMessages(source);
    const title = source.chat.title || 'Chat';
    const created = route === 'bridge' ? await bridge.importChat(title, messages) : await local.importChat(title, messages);
    tab.chatId = created.id;
    if (route === 'plugin') tab.engine = 'plugin';
    else delete tab.engine;
    tab.provider = choice.provider;
    tab.model = choice.model;
    delete tab.effort;
    delete tab.options;
    if (route === 'bridge') this.#chats = (await bridge.chats().catch(() => null)) ?? this.#chats;
    else this.#pluginEngineChats = (await local.chats().catch(() => null)) ?? this.#pluginEngineChats;
    this.#fillChats();
    this.#views.get(tab.id)?.destroy();
    this.#views.delete(tab.id);
    if (this.#layout) this.#commit(this.#layout);
    this.#views.get(tab.id)?.focus();
  }

  #routeForProvider(provider: string): 'plugin' | 'bridge' | null {
    if (this.#pluginEngineProviders.some((candidate) => candidate.id === provider)) return 'plugin';
    if (this.#providers.some((candidate) => candidate.id === provider)) return 'bridge';
    return null;
  }

  /** The pre-unified browser-local provider was named `ollama`; its Qwen id is unambiguous. */
  #legacyNativeProvider(provider: string | undefined, model: string | undefined): string | null {
    if (provider !== 'ollama' || !model) return null;
    const native = this.#pluginEngineProviders.find((candidate) => candidate.models.some((candidateModel) => candidateModel.id === model));
    return native?.id ?? null;
  }

  /** A new tab follows the saved default model, then falls back to browser-local. */
  #preferredRoute(): 'plugin' | 'bridge' {
    const selected = this.#routeForProvider(this.#dependencies.prefs.get().provider);
    if (selected) return selected;
    return this.#pluginEngineProviders.some((provider) => provider.models.length > 0) ? 'plugin' : 'bridge';
  }

  /** A model selected in an unused tab owns its transport before a turn starts. */
  #syncUnusedTabRoute(tab: Tab): boolean {
    if (tab.chatId) return false;
    const selected = this.#routeForProvider(tab.provider ?? this.#dependencies.prefs.get().provider) ?? this.#preferredRoute();
    const current = tab.engine === 'plugin' ? 'plugin' : 'bridge';
    if (current === selected) return false;
    if (selected === 'plugin') tab.engine = 'plugin';
    else delete tab.engine;
    return true;
  }

  /** An empty tab can become the model's route without making the user choose an engine first. */
  #chooseRoute(tab: Tab, choice: { provider: string; model: string }): void {
    if (tab.chatId) return;
    const route = this.#routeForProvider(choice.provider);
    if (!route) return;
    if (route === 'plugin') tab.engine = 'plugin';
    else delete tab.engine;
    tab.provider = choice.provider;
    tab.model = choice.model;
    delete tab.effort;
    delete tab.options;
    const view = this.#views.get(tab.id);
    view?.destroy();
    this.#views.delete(tab.id);
    if (this.#layout) this.#commit(this.#layout);
    this.#views.get(tab.id)?.focus();
  }

  #focusGroup(layout: LayoutNode): Group {
    return (this.#focusTab ? groupOf(layout, this.#focusTab) : null) ?? (groups(layout)[0] as Group);
  }

  #view(tab: Tab): ChatView {
    const existing = this.#views.get(tab.id);
    if (existing) return existing;
    const engineClient = tab.engine === 'plugin' ? this.#dependencies.pluginEngine : undefined;
    const client = engineClient?.asBridgeClient() ?? this.#dependencies.bridge;
    const viewDependencies: ViewDeps = {
      doc: this.#doc,
      ...(tab.engine === 'plugin' ? { engine: 'plugin' as const } : {}),
      bridge: client,
      bridgeService: this.#dependencies.bridge,
      ...(this.#dependencies.pluginEngine ? { pluginEngine: this.#dependencies.pluginEngine } : {}),
      ...(this.#dependencies.searchNotes ? { searchNotes: this.#dependencies.searchNotes } : {}),
      ...(this.#dependencies.showsGraph ? { showsGraph: this.#dependencies.showsGraph } : {}),
      bridgeSetup: this.#dependencies.bridgeSetup,
      bridgeProbe: this.#dependencies.bridgeProbe,
      editor: this.#dependencies.editor,
      prefs: this.#dependencies.prefs,
      providers: () => this.#providersForTab(tab),
      routeForProvider: (provider) => this.#routeForProvider(provider),
      onRouteChoice: (choice) => this.#chooseRoute(tab, choice),
      onHandOff: (choice) => this.#handOff(tab, choice),
      onChange: () => this.#changed(),
      onProviderChange: () => {
        const current = this.#views.get(tab.id);
        if (current) this.#paintUsage(current);
      },
      onFocus: () => {
        if (this.#focusTab === tab.id) return;
        this.#focusTab = tab.id;
        this.#markFocus();
        this.#fillChats();
      },
      onChatCreated: (chat) => {
        if (tab.engine === 'plugin') this.#pluginEngineChats.unshift(chat);
        else this.#chats.unshift(chat);
        this.#fillChats();
      },
      onConn: (connection) => {
        if (tab.engine === 'plugin') this.#views.get(tab.id)?.setConnection(connection);
        else this.#conn(connection);
      },
      onError: (error) => {
        if (tab.engine === 'plugin') this.#nativeError(error);
        else this.#connError(error);
      },
      onPrefs: () => {
        for (const view of this.#views.values()) view.refreshPrefs();
      },
      onBridgeRestart: () => void this.#refreshVersion(),
      onUsage: (usage) => {
        this.#usage = usage;
        for (const view of this.#views.values()) this.#paintUsage(view);
      },
      credits: () => this.#usage?.credits !== false,
      openRules: () => void this.#openRules(),
    };
    const chatList = tab.engine === 'plugin' ? this.#pluginEngineChats : this.#chats;
    const view = new ChatView(tab, chatList.find((chat) => chat.id === tab.chatId)?.title ?? 'New chat', viewDependencies);
    view.setPage(this.#page);
    view.setConnection(tab.engine === 'plugin' ? { state: 'live', mode: 'direct' } : this.#connection);
    view.setActivityDetail(this.#dependencies.prefs.get().activityDetail);
    view.fillProviders();
    this.#paintUsage(view);
    this.#paintDraft(view);
    this.#views.set(tab.id, view);
    return view;
  }

  #strip(group: Group): HTMLElement {
    const strip = this.#h('div', 'lsai-tabs');
    strip.setAttribute('role', 'tablist');
    for (const tab of group.tabs) {
      const view = this.#view(tab);
      const tabElement = this.#h('div', `lsai-tab${tab.id === group.active ? ' lsai-on' : ''}${tab.id === this.#focusTab ? ' lsai-focus' : ''}${view.busy ? ' lsai-busy' : ''}${view.attention ? ' lsai-attn' : ''}`);
      const tabTitle = view.attention ? `${view.title} (waiting for your approval)` : view.title;
      tabElement.dataset.tab = tab.id;
      tabElement.id = `lsai-tab-${tab.id}`;
      tabElement.setAttribute('aria-label', tabTitle);
      tabElement.tabIndex = tab.id === group.active ? 0 : -1;
      tabElement.setAttribute('role', 'tab');
      tabElement.setAttribute('aria-selected', String(tab.id === group.active));
      tabElement.setAttribute('aria-controls', `lsai-panel-${tab.id}`);
      view.root.id = `lsai-panel-${tab.id}`;
      view.root.setAttribute('role', 'tabpanel');
      view.root.setAttribute('aria-labelledby', tabElement.id);
      const close = this.#button('lsai-tab-close', '', 'Close this tab', () => this.#closeTab(tab.id));
      close.appendChild(icon(this.#doc, 'close', 12));
      const label = this.#h('span', 'lsai-tab-label', view.title);
      const showTitle = (): void => this.#showTabHover(tabElement, label, tabTitle);
      tabElement.append(label, close);
      tabElement.addEventListener('pointerenter', showTitle);
      tabElement.addEventListener('pointerleave', () => this.#hideTabHover());
      tabElement.addEventListener('focusin', showTitle);
      tabElement.addEventListener('focusout', (event) => {
        if (!tabElement.contains(event.relatedTarget as Node | null)) this.#hideTabHover();
      });
      tabElement.addEventListener('pointerdown', (event) => this.#pressTab(event, tab));
      tabElement.addEventListener('keydown', (event) => {
        if (event.target !== tabElement) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          this.#showTab(tab.id, false);
          return;
        }
        const activeIndex = group.tabs.findIndex((candidate) => candidate.id === tab.id);
        const next = event.key === 'Home' ? group.tabs[0] : event.key === 'End' ? group.tabs[group.tabs.length - 1] : event.key === 'ArrowRight' ? group.tabs[(activeIndex + 1) % group.tabs.length] : event.key === 'ArrowLeft' ? group.tabs[(activeIndex + group.tabs.length - 1) % group.tabs.length] : null;
        if (next) {
          event.preventDefault();
          this.#showTab(next.id, false);
        }
      });
      strip.appendChild(tabElement);
    }
    const addButton = this.#button('lsai-tab-new', '', 'New chat in a new tab', () => this.#newTab(group.id));
    addButton.appendChild(icon(this.#doc, 'plus', 14));
    strip.appendChild(addButton);
    return strip;
  }

  /** Show a full title only when its label is actually cropped. */
  #showTabHover(tab: HTMLElement, label: HTMLElement, title: string): void {
    this.#hideTabHover();
    if (label.scrollWidth <= label.clientWidth + 1) return;
    const tip = this.#h('div', 'lsai-tab-hover', title);
    tip.id = `lsai-tab-hover-${createTabLayoutId()}`;
    tip.setAttribute('role', 'tooltip');
    tab.setAttribute('aria-describedby', tip.id);
    this.root.appendChild(tip);

    const base = this.root.getBoundingClientRect();
    const rect = tab.getBoundingClientRect();
    const margin = 8;
    tip.style.maxWidth = `${Math.max(120, base.width - margin * 2)}px`;
    const tipRect = tip.getBoundingClientRect();
    const left = Math.max(margin, Math.min(rect.left - base.left, base.width - tipRect.width - margin));
    const below = rect.bottom - base.top + 6;
    const above = rect.top - base.top - tipRect.height - 6;
    const top = below + tipRect.height <= base.height - margin || above < margin ? below : above;
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
    this.#tabHover = { tip, tab };
  }

  #hideTabHover(): void {
    const hover = this.#tabHover;
    if (!hover) return;
    hover.tab.removeAttribute('aria-describedby');
    hover.tip.remove();
    this.#tabHover = null;
  }

  #nodeEl(node: LayoutNode, path = ''): HTMLElement {
    if (node.kind === 'split') {
      const splitElement = this.#h('div', `lsai-split lsai-split-${node.dir}`);
      const firstChild = this.#nodeEl(node.a, `${path}a`);
      const secondChild = this.#nodeEl(node.b, `${path}b`);
      this.#share(firstChild, secondChild, node.ratio);
      const sash = this.#h('div', 'lsai-sash');
      sash.title = 'Drag to resize, double-click for half and half';
      sash.addEventListener('pointerdown', (event) => this.#pressSash(event, sash, splitElement, firstChild, secondChild, node, path));
      sash.addEventListener('dblclick', () => {
        if (this.#layout) this.#commit(setRatio(this.#layout, path, 0.5));
      });
      splitElement.append(firstChild, sash, secondChild);
      return splitElement;
    }
    const groupElement = this.#h('div', 'lsai-group');
    groupElement.dataset.group = node.id;
    const strip = this.#strip(node);
    this.#strips.set(node.id, strip);
    const body = this.#h('div', 'lsai-group-body');
    for (const tab of node.tabs) body.appendChild(this.#view(tab).root);
    groupElement.append(strip, body);
    return groupElement;
  }

  #share(firstChild: HTMLElement, secondChild: HTMLElement, ratio: number): void {
    firstChild.style.flex = `${ratio} 1 0`;
    secondChild.style.flex = `${1 - ratio} 1 0`;
  }

  /** Follows the pointer on the elements themselves, so the chats aren't rebuilt while you drag. */
  #pressSash(event: PointerEvent, sash: HTMLElement, box: HTMLElement, firstChild: HTMLElement, secondChild: HTMLElement, split: Split, path: string): void {
    if (event.button !== 0) return;
    event.preventDefault();
    sash.setPointerCapture(event.pointerId);
    let ratio: number | null = null;
    const move = (pointerEvent: PointerEvent): void => {
      const boxBounds = box.getBoundingClientRect();
      ratio = clampRatio(split.dir === 'row' ? (pointerEvent.clientX - boxBounds.left) / boxBounds.width : (pointerEvent.clientY - boxBounds.top) / boxBounds.height);
      this.#share(firstChild, secondChild, ratio);
    };
    const up = (): void => {
      sash.removeEventListener('pointermove', move);
      sash.removeEventListener('pointerup', up);
      sash.removeEventListener('pointercancel', up);
      if (ratio === null || !this.#layout) return;
      this.#layout = setRatio(this.#layout, path, ratio);
      this.#save();
    };
    sash.addEventListener('pointermove', move);
    sash.addEventListener('pointerup', up);
    sash.addEventListener('pointercancel', up);
  }

  #render(): void {
    const layout = this.#layout;
    if (!layout) return;
    this.#hideTabHover();
    const views = [...this.#views.values()];
    const typingView = views.find((view) => view.focused);
    for (const view of views) view.keepScroll();
    // First, so the tab rows drawn below show what being seen changed.
    for (const group of groups(layout)) for (const tab of group.tabs) this.#view(tab).setVisible(tab.id === group.active);
    this.#strips.clear();
    this.#els.area.replaceChildren(this.#nodeEl(layout));
    for (const view of views) view.restoreScroll();
    typingView?.focus();
    this.#fillChats();
  }

  #save(): void {
    const text = JSON.stringify(this.#layout);
    if (text === this.#savedLayout) return;
    this.#savedLayout = text;
    this.#dependencies.prefs.set({ layout: text });
  }

  /** Only the tab you're in looks selected: the others show which chat is open in their split, no more. */
  #markFocus(): void {
    for (const el of this.#els.area.querySelectorAll<HTMLElement>('.lsai-tab')) el.classList.toggle('lsai-focus', el.dataset.tab === this.#focusTab);
  }

  /** A tab's title, state or model changed: repaint the rows without touching the chats. A row that reads the same is left alone. */
  #changed(): void {
    const layout = this.#layout;
    if (!layout) return;
    this.#hideTabHover();
    for (const group of groups(layout)) {
      const oldStrip = this.#strips.get(group.id);
      if (!oldStrip) continue;
      const strip = this.#strip(group);
      if (strip.isEqualNode(oldStrip)) continue;
      oldStrip.replaceWith(strip);
      this.#strips.set(group.id, strip);
    }
    for (const view of this.#views.values()) this.#paintDraft(view);
    this.#fillChats();
    this.#save();
  }

  #commit(layout: LayoutNode): void {
    this.#layout = layout;
    this.#render();
    this.#save();
  }

  /** Every tab of a split is already in place, so this only changes which one shows. Nothing else is touched. */
  #showTab(id: string, focusComposer = true): void {
    if (!this.#layout) return;
    this.#focusTab = id;
    const layout = activate(this.#layout, id);
    this.#layout = layout;
    for (const group of groups(layout)) for (const tab of group.tabs) this.#view(tab).setVisible(tab.id === group.active);
    this.#changed();
    if (focusComposer) this.#views.get(id)?.focus();
    else [...this.#els.area.querySelectorAll<HTMLElement>('.lsai-tab')].find((el) => el.dataset.tab === id)?.focus();
  }

  #newTab(groupId: string, chatId: string | null = null, engine?: 'bridge' | 'plugin'): void {
    if (!this.#layout) return;
    const route = engine ?? this.#preferredRoute();
    const tab: Tab = { id: createTabLayoutId(), chatId, ...(route === 'plugin' ? { engine: route } : {}) };
    this.#focusTab = tab.id;
    this.#commit(addTab(this.#layout, groupId, tab));
    this.#views.get(tab.id)?.focus();
  }

  async #openChat(id: string, engine: 'bridge' | 'plugin' = 'plugin'): Promise<void> {
    const layout = this.#layout;
    if (!layout) return;
    const existingTab = allTabs(layout).find((tab) => tab.chatId === id && (tab.engine === 'plugin') === (engine === 'plugin'));
    if (existingTab) return this.#showTab(existingTab.id);
    if (engine === 'plugin') return this.#newTab(this.#focusGroup(layout).id, id, 'plugin');
    const focusedGroup = this.#focusGroup(layout);
    const focusedView = this.#views.get(focusedGroup.active);
    if (!focusedView?.unused) return this.#newTab(focusedGroup.id, id);
    await focusedView.openChat(id, this.#chats.find((chat) => chat.id === id)?.title ?? 'Chat');
    this.#changed();
  }

  /** Bridge turns keep running after close; a native review card must not outlive its only tab. */
  #closeTab(id: string): void {
    if (!this.#layout) return;
    const closing = allTabs(this.#layout).find((tab) => tab.id === id);
    if (closing?.engine === 'plugin' && closing.chatId) void this.#dependencies.pluginEngine?.cancel(closing.chatId);
    const next = closeTab(this.#layout, id);
    this.#views.get(id)?.destroy();
    this.#views.delete(id);
    const route = this.#preferredRoute();
    const layout = next ?? newGroup(createTabLayoutId(), { id: createTabLayoutId(), chatId: null, ...(route === 'plugin' ? { engine: 'plugin' as const } : {}) });
    if (this.#focusTab === id) this.#focusTab = this.#focusGroup(layout).active;
    this.#commit(layout);
  }

  // ---------- dragging a tab ----------

  /** Where a tab would land. Over a tab row it joins at that spot; over a chat, the part decides. */
  #dropAt(x: number, y: number, tabId: string): Drop | null {
    const el = this.#doc.elementFromPoint(x, y);
    const group = el?.closest<HTMLElement>('.lsai-group');
    const groupId = group?.dataset.group;
    const body = group?.querySelector('.lsai-group-body');
    if (!group || !groupId || !body) return null;
    const strip = el?.closest('.lsai-tabs');
    const rect = body.getBoundingClientRect();
    if (!strip) return { groupId, zone: zoneAt(rect, x, y), rect };
    const otherTabs = [...strip.querySelectorAll<HTMLElement>('.lsai-tab')].filter((tab) => tab.dataset.tab !== tabId);
    const index = otherTabs.filter((tab) => {
      const tabBounds = tab.getBoundingClientRect();
      return x > tabBounds.left + tabBounds.width / 2;
    }).length;
    return { groupId, zone: 'center', index, rect };
  }

  #markDrop(mark: HTMLElement, drop: Drop | null): void {
    mark.hidden = drop === null;
    if (!drop) return;
    const { width, height } = drop.rect;
    const base = this.root.getBoundingClientRect();
    const left = drop.rect.left - base.left + (drop.zone === 'right' ? width / 2 : 0);
    const top = drop.rect.top - base.top + (drop.zone === 'bottom' ? height / 2 : 0);
    const wide = drop.zone === 'left' || drop.zone === 'right' ? width / 2 : width;
    const tall = drop.zone === 'top' || drop.zone === 'bottom' ? height / 2 : height;
    mark.style.cssText = `left:${left}px;top:${top}px;width:${wide}px;height:${tall}px`;
  }

  /** A press that doesn't move is a click. Pointer events rather than HTML drag and drop, which Logseq uses for blocks. */
  #pressTab(e: PointerEvent, tab: Tab): void {
    if (e.button !== 0 || (e.target as HTMLElement).closest('button')) return;
    this.#hideTabHover();
    const doc = this.#doc;
    const start = { x: e.clientX, y: e.clientY };
    const mark = this.#h('div', 'lsai-drop');
    let ghost: HTMLElement | null = null;
    let drop: Drop | null = null;
    const end = (): void => {
      doc.removeEventListener('pointermove', move);
      doc.removeEventListener('pointerup', up);
      doc.removeEventListener('pointercancel', end);
      doc.removeEventListener('keydown', escape, true);
      ghost?.remove();
      mark.remove();
      this.root.classList.remove('lsai-dragging');
    };
    const move = (ev: PointerEvent): void => {
      if (!ghost) {
        if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < DRAG_START_PX) return;
        ghost = this.#h('div', 'lsai-ghost', this.#views.get(tab.id)?.title ?? '');
        this.root.append(mark, ghost);
        this.root.classList.add('lsai-dragging');
      }
      // Inside the panel, so it stays readable next to the window's edge.
      const base = this.root.getBoundingClientRect();
      ghost.style.left = `${Math.max(0, Math.min(ev.clientX - base.left + 10, base.width - ghost.offsetWidth - 4))}px`;
      ghost.style.top = `${ev.clientY - base.top + 10}px`;
      drop = this.#dropAt(ev.clientX, ev.clientY, tab.id);
      this.#markDrop(mark, drop);
    };
    const up = (): void => {
      const dragged = ghost !== null;
      end();
      if (!dragged) return this.#showTab(tab.id);
      if (!drop || !this.#layout) return;
      this.#focusTab = tab.id;
      this.#commit(moveTab(this.#layout, tab.id, drop.groupId, drop.zone, createTabLayoutId(), drop.index));
    };
    const escape = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape') end();
    };
    doc.addEventListener('pointermove', move);
    doc.addEventListener('pointerup', up);
    doc.addEventListener('pointercancel', end);
    doc.addEventListener('keydown', escape, true);
  }
}
