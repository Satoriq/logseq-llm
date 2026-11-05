import { BridgeError } from './bridge';
import type { BridgeClient, ConnState } from './bridge';
import { ChangeCards } from './changes';
import { ChatView } from './chatview';
import type { ViewDeps } from './chatview';
import { icon } from './icons';
import type { IconName } from './icons';
import { Inbox } from './inbox';
import { actionFor, cleanKeys } from './keys';
import type { MenuRow } from './menu';
import { activate, addTab, allTabs, clampRatio, closeTab, groupOf, groups, moveTab, newGroup, parseLayout, setRatio, zoneAt } from './layout';
import type { Group, LayoutNode, Split, Tab, Zone } from './layout';
import { usageText } from './usage';
import type { Usage } from './usage';
import { PANEL_VERSION } from './version';
import type { BridgeEvent, ChatMeta, EditorPort, Prefs, ProviderInfo } from './types';

/**
 * The panel's shell: the top bar, the sidebar with your chats, your instructions, the Inbox, and the tabs and splits. Each tab is a ChatView (chatview.ts). Built with createElement/textContent only (see render.ts for the
 * rules). It depends on nothing Logseq-specific except the EditorPort, so it can be tested in a
 * plain browser page.
 */

export type PanelDeps = {
  doc: Document;
  /** null when the bridge URL/token isn't configured yet. */
  bridge: BridgeClient | null;
  editor: EditorPort;
  prefs: { get: () => Prefs; set: (p: Partial<Prefs>) => void };
  onClose: () => void;
};

/** How long a finished card from a connected app stays in view. */
const APP_CARD_KEPT_MS = 8000;
/** A press on a tab turns into a drag after this many pixels. */
const DRAG_START_PX = 6;
/** From this width the sidebar sits next to the chats instead of over them (see panel.css). */
const SIDE_STAYS_PX = 640;

type Drop = { groupId: string; zone: Zone; index?: number; rect: DOMRect };

function newId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export class Panel {
  readonly root: HTMLElement;
  #d: PanelDeps;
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
  #chats: ChatMeta[] = [];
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
  /** Cards from connected apps, in their own place: they belong to no chat. */
  #appChanges: ChangeCards;
  /** The open instructions editor, if any. */
  #instr: { root: HTMLElement; close: (force?: boolean) => void; showRules: () => void } | null = null;

  constructor(root: HTMLElement, deps: PanelDeps) {
    this.root = root;
    this.#d = deps;
    this.#doc = deps.doc;
    this.#appChanges = new ChangeCards({
      doc: deps.doc,
      bridge: () => this.#d.bridge,
      onChange: () => {
        this.#els.apps.scrollTop = this.#els.apps.scrollHeight;
      },
      applyAllHint: 'Apply this and any further changes from this app, until it goes quiet for 2 minutes (10 minutes at most)',
    });
    this.#inbox = new Inbox({
      doc: deps.doc,
      bridge: () => this.#d.bridge,
      editor: deps.editor,
      openChat: (id) => void this.showChat(id),
      onChange: () => {
        for (const v of this.#views.values()) this.#paintDraft(v);
      },
      closed: () => deps.prefs.get().inboxClosed === true,
      setClosed: (closed) => deps.prefs.set({ inboxClosed: closed }),
    });
    this.#build();
  }

  // ---------- DOM helpers ----------

  #h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
    const e = this.#doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  #button(cls: string, text: string, title: string, onClick: () => void): HTMLButtonElement {
    const b = this.#h('button', cls, text);
    b.type = 'button';
    b.title = title;
    b.addEventListener('click', (e) => {
      e.preventDefault();
      onClick();
    });
    return b;
  }

  #iconButton(cls: string, name: IconName, title: string, onClick: () => void): HTMLButtonElement {
    const b = this.#button(cls, '', title, onClick);
    b.setAttribute('aria-label', title);
    b.appendChild(icon(this.#doc, name, 18));
    return b;
  }

  /** A row in the sidebar. */
  #nav(name: IconName, label: string, title: string, onClick: () => void): HTMLButtonElement {
    const b = this.#button('lsai-nav', '', title, onClick);
    b.append(icon(this.#doc, name, 18), this.#h('span', undefined, label));
    return b;
  }

  #build(): void {
    const head = this.#h('div', 'lsai-head');
    const alert = this.#h('div', 'lsai-status lsai-alert');
    head.append(
      this.#iconButton('lsai-icon lsai-side-toggle', 'sidebar', 'Show or hide your chats', () => this.#toggleSide()),
      alert,
      this.#iconButton('lsai-icon lsai-close', 'close', 'Close the panel', () => this.#d.onClose()),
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
    sideFoot.append(status, this.#iconButton('lsai-icon', 'settings', 'Plugin settings: models and keyboard', () => this.#d.editor.openPluginSettings()));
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
    this.root.addEventListener('keydown', (e) => this.#shortcut(e), true);

    // ⌘↩ answers a waiting card, before the chat input takes it for Send.
    this.root.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || !this.#focused()?.applyCard()) return;
        e.preventDefault();
        e.stopPropagation();
      },
      true,
    );

    // Typing in the panel must not trigger Logseq's keyboard shortcuts.
    for (const type of ['keydown', 'keyup', 'keypress'] as const) {
      this.root.addEventListener(type, (e) => e.stopPropagation());
    }

    const main = this.#h('div', 'lsai-main');
    main.append(head, setup, area, this.#inbox.root, apps);
    this.root.append(side, scrim, main);
    this.#els = { status, alert, side, chatList, search, setup, area, apps, instrBtn };
  }

  #paintDraft(view: ChatView): void {
    const job = this.#inbox.draftFor(view.tab.chatId);
    view.setDraft(job, async (d) => {
      if (job) await this.#inbox.decide(job, d);
    });
  }

  /** By the percent: closing it at 93% shouldn't hide 99%. */
  #usageKey(u: Usage): string {
    return `${u.status} ${u.window ?? ''} ${Math.floor((u.used ?? 0) * 20)}`;
  }

  /** Your plan's limit: above the box, in every tab, rather than a line in every reply. */
  #paintUsage(view: ChatView): void {
    const u = this.#usage;
    const closed = !u || this.#usageKey(u) === this.#usageClosed;
    view.setBanner(closed ? null : usageText(u), () => {
      if (u) this.#usageClosed = this.#usageKey(u);
      for (const v of this.#views.values()) this.#paintUsage(v);
    });
  }

  #shortcut(e: KeyboardEvent): void {
    const target = e.target as HTMLElement;
    const action = actionFor(e, cleanKeys(this.#d.prefs.get().keys));
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    // Claimed either way, so ⌘Q in a settings window doesn't quit Logseq, but that's no time to change tabs.
    const layout = this.#layout;
    if (!layout || target.closest('.lsai-modal-wrap') || this.#instr) return;
    if (action === 'closeTab') {
      if (this.#focusTab) this.#closeTab(this.#focusTab);
      this.focus();
      return;
    }
    const tabs = allTabs(layout);
    const at = tabs.findIndex((t) => t.id === this.#focusTab);
    const next = tabs[(at + (action === 'nextTab' ? 1 : tabs.length - 1)) % tabs.length];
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
    const b = this.#d.bridge;
    const root = this.#h('div', 'lsai-instr');
    const title = this.#h('div', 'lsai-instr-head');
    title.append(this.#h('strong', undefined, 'Global prompt'), this.#h('span', 'lsai-hint', 'kept on this Mac · every chat'));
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
      const n = text.value.trim().length;
      count.textContent = `${n} / ${max}`;
      count.classList.toggle('lsai-bad', n > max);
      save.disabled = !loaded || n > max || text.value.trim() === saved;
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
      if (!b) return;
      rulesSave.disabled = true;
      rulesReset.disabled = true;
      rulesState.className = 'lsai-hint';
      rulesState.textContent = 'Saving…';
      try {
        const r = await b.saveRules(value);
        showRules(r.rules, r.rulesEdited);
        rulesState.textContent = r.rulesEdited ? 'Saved. Used from your next message.' : 'Back to the default. Used from your next message.';
        rulesState.className = 'lsai-hint lsai-good';
      } catch (err) {
        rulesState.textContent = `Not saved: ${(err as Error).message}`;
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
      if (!b || save.disabled) return;
      save.disabled = true;
      state.className = 'lsai-hint';
      state.textContent = 'Saving…';
      try {
        const r = await b.saveInstructions(text.value);
        saved = r.text;
        text.value = r.text;
        warnedDirty = false;
        state.textContent = r.text === '' ? 'Cleared. The AI uses only the built-in rules.' : 'Saved. Used from your next message.';
        state.className = 'lsai-hint lsai-good';
      } catch (err) {
        state.textContent = `Not saved: ${(err as Error).message}`;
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
    rulesText.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault();
        if (!rulesSave.disabled) void doSaveRules(rulesText.value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        done();
      }
    });
    text.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && (e.key === 's' || e.key === 'Enter')) {
        e.preventDefault();
        void doSave();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        done();
      }
    });

    this.#instr = {
      root,
      close: done,
      showRules: () => {
        builtIn.open = true;
        builtIn.scrollIntoView({ block: 'start' });
        rulesText.focus();
      },
    };
    this.#els.instrBtn.classList.add('lsai-on');
    this.#els.area.hidden = true;
    this.#els.area.after(root);
    text.disabled = true;
    state.textContent = 'Loading…';
    refresh();
    if (!b) {
      state.textContent = 'Connect the bridge first (see the setup notes).';
      state.className = 'lsai-hint lsai-bad';
      return;
    }
    try {
      const r = await b.instructions();
      saved = r.text;
      max = r.maxChars;
      text.value = r.text;
      maxRules = r.maxRules;
      showRules(r.rules, r.rulesEdited);
      if (r.memoryPage) {
        const page = r.memoryPage;
        memory.append(
          this.#h('span', undefined, `Memory: Claude keeps what it learns about you on the page "${page}" (you approve each change). `),
          this.#button('lsai-linkbtn', 'Open it', `Open "${page}" in Logseq`, () => this.#d.editor.openPage(page)),
        );
        memory.hidden = false;
      }
      loaded = true;
      text.disabled = false;
      state.textContent = r.updatedAt ? `Last saved ${new Date(r.updatedAt).toLocaleString()}` : '';
      refreshRules();
      text.focus();
    } catch (err) {
      const old = err instanceof BridgeError && err.status === 404;
      state.textContent = old ? 'This bridge is too old for instructions: update it (bridge 0.7.0 or newer) and restart it.' : `Could not load: ${(err as Error).message}`;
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
    const b = this.#d.bridge;
    if (!b) {
      this.#setup('Not set up yet', [
        'Start the bridge in Terminal:  node bin/logseq-ai-bridge.ts start',
        'Then copy its token:  node bin/logseq-ai-bridge.ts token',
        'Paste the token into Settings → Plugins → Logseq AI → Bridge token.',
      ]);
      return;
    }
    try {
      const h = await b.health();
      this.#bridgeVersion = h.version ?? '?';
      this.#conn({ state: 'live', mode: b.mode });
      this.#providers = await b.providers();
      this.#chats = await b.chats();
    } catch (err) {
      this.#connError(err);
      return;
    }
    this.#fillChats();
    const prefs = this.#d.prefs.get();
    const known = new Set(this.#chats.map((c) => c.id));
    // Before tabs, the panel remembered one chat.
    const layout = (prefs.layout ? parseLayout(prefs.layout) : null) ?? newGroup(newId(), { id: newId(), chatId: prefs.chatId ?? null });
    for (const t of allTabs(layout)) if (t.chatId && !known.has(t.chatId)) t.chatId = null;
    this.#layout = layout;
    this.#focusTab = groups(layout)[0]?.active ?? null;
    this.#render();
    void this.#inbox.refresh();
  }

  /** The default model changed. A tab that has its own stays as it is. */
  defaultsChanged(): void {
    for (const v of this.#views.values()) v.fillProviders();
  }

  /** The Inbox changed: an answer also means a new chat for the list. */
  async inboxChanged(): Promise<void> {
    await this.#started;
    await this.#inbox.refresh();
    const chats = await this.#d.bridge?.chats().catch(() => null);
    if (chats) {
      this.#chats = chats;
      this.#fillChats();
    }
  }

  destroy(): void {
    for (const v of this.#views.values()) v.destroy();
    this.#views.clear();
    this.#appChanges.clear();
  }

  /** An approval event from a connected app (main.ts follows those, even with the panel closed). */
  appEvent(ev: BridgeEvent): void {
    this.#appChanges.onEvent(ev, () => this.#els.apps);
    // These cards belong to no chat, so a finished one leaves. One from the backlog goes at once.
    if (ev.type === 'approval.resolved') {
      const id = String(ev.data.id);
      setTimeout(() => this.#appChanges.drop(id), Date.now() - ev.ts > APP_CARD_KEPT_MS ? 0 : APP_CARD_KEPT_MS);
    }
  }

  focus(): void {
    this.#focused()?.focus();
  }

  /** Shows a chat, in a new tab if it isn't in one. The list may be older than the chat. */
  async showChat(id: string): Promise<void> {
    await this.#started;
    if (!this.#chats.some((c) => c.id === id)) {
      this.#chats = (await this.#d.bridge?.chats().catch(() => null)) ?? this.#chats;
      this.#fillChats();
    }
    await this.#openChat(id);
  }

  /** Called on route changes: the page chip follows the page you're viewing. */
  setCurrentPage(page: { uuid: string; title: string; kind: 'page' | 'block' } | null): void {
    this.#page = page;
    for (const v of this.#views.values()) v.setPage(page);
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
    for (const l of lines) box.appendChild(this.#h('div', 'lsai-mono', l));
    this.#els.setup.replaceChildren(box);
    this.#els.setup.hidden = false;
  }

  #connError(err: unknown): void {
    const e = err instanceof BridgeError ? err : new BridgeError(0, String((err as Error)?.message ?? err));
    const origin = (() => {
      try {
        return globalThis.location.origin;
      } catch {
        return '?';
      }
    })();
    if (e.status === 401) {
      this.#setup('The bridge rejected the token', ['Run:  node bin/logseq-ai-bridge.ts token', 'and paste it into the plugin settings again.']);
    } else if (e.status === 403) {
      this.#setup('The bridge refused this connection', [
        e.message,
        `This plugin's origin is: ${origin}`,
        'If that is not in "allowedOrigins" in the bridge config.json, add it and restart the bridge.',
      ]);
    } else {
      this.#setup('Cannot reach the bridge', [e.message, 'Is it running?  node bin/logseq-ai-bridge.ts start']);
    }
  }

  async #refreshVersion(): Promise<void> {
    const b = this.#d.bridge;
    const h = await b?.health().catch(() => null);
    if (!b || !h?.version) return;
    this.#bridgeVersion = h.version;
    this.#conn({ state: 'live', mode: b.mode });
  }

  #conn(s: ConnState): void {
    const el = this.#els.status;
    this.#els.alert.textContent = s.state === 'retrying' ? `Reconnecting… ${s.error ?? ''}` : '';
    if (s.state === 'live') {
      this.#els.setup.hidden = true;
      el.textContent = `Connected${s.mode === 'proxy' ? ' (via Logseq)' : ''} · panel ${PANEL_VERSION} · bridge ${this.#bridgeVersion}`;
      el.className = 'lsai-status lsai-good';
    } else if (s.state === 'retrying') {
      el.textContent = `Reconnecting… ${s.error ?? ''}`;
      el.className = 'lsai-status lsai-bad';
    } else {
      el.textContent = 'Connecting…';
      el.className = 'lsai-status';
    }
  }

  /** Your chats in the sidebar. A dot: a reply is running, or something waits for you. */
  #fillChats(): void {
    const needle = this.#els.search.value.trim().toLowerCase();
    const views = [...this.#views.values()];
    const rows = this.#chats
      .filter((c) => c.title.toLowerCase().includes(needle))
      .map((c) => {
        const view = views.find((v) => v.tab.chatId === c.id);
        const shown = this.#focused()?.tab.chatId === c.id;
        const row = this.#nav('chat', c.title, c.title, () => {
          void this.#openChat(c.id);
          this.#closeSide();
        });
        row.classList.add('lsai-chat-row');
        if (shown) row.classList.add('lsai-on');
        if (view?.busy || view?.attention) row.appendChild(this.#h('span', 'lsai-dot'));
        return row;
      });
    this.#els.chatList.replaceChildren(...rows);
  }

  // ---------- tabs and splits ----------

  #focused(): ChatView | null {
    return this.#focusTab ? (this.#views.get(this.#focusTab) ?? null) : null;
  }

  #focusGroup(layout: LayoutNode): Group {
    return (this.#focusTab ? groupOf(layout, this.#focusTab) : null) ?? (groups(layout)[0] as Group);
  }

  #view(tab: Tab): ChatView {
    const existing = this.#views.get(tab.id);
    if (existing) return existing;
    const deps: ViewDeps = {
      doc: this.#doc,
      bridge: this.#d.bridge,
      editor: this.#d.editor,
      prefs: this.#d.prefs,
      providers: () => this.#providers,
      onChange: () => this.#changed(),
      onFocus: () => {
        if (this.#focusTab === tab.id) return;
        this.#focusTab = tab.id;
        this.#markFocus();
        this.#fillChats();
      },
      onChatCreated: (chat) => {
        this.#chats.unshift(chat);
        this.#fillChats();
      },
      onConn: (s) => this.#conn(s),
      onError: (err) => this.#connError(err),
      onPrefs: () => {
        for (const v of this.#views.values()) v.refreshPrefs();
      },
      onBridgeRestart: () => void this.#refreshVersion(),
      onUsage: (u) => {
        this.#usage = u;
        for (const v of this.#views.values()) this.#paintUsage(v);
      },
      credits: () => this.#usage?.credits !== false,
      openRules: () => void this.#openRules(),
    };
    const view = new ChatView(tab, this.#chats.find((c) => c.id === tab.chatId)?.title ?? 'New chat', deps);
    view.setPage(this.#page);
    view.fillProviders();
    this.#paintUsage(view);
    this.#paintDraft(view);
    this.#views.set(tab.id, view);
    return view;
  }

  #strip(g: Group): HTMLElement {
    const strip = this.#h('div', 'lsai-tabs');
    strip.setAttribute('role', 'tablist');
    for (const t of g.tabs) {
      const v = this.#view(t);
      const el = this.#h('div', `lsai-tab${t.id === g.active ? ' lsai-on' : ''}${t.id === this.#focusTab ? ' lsai-focus' : ''}${v.busy ? ' lsai-busy' : ''}${v.attention ? ' lsai-attn' : ''}`);
      el.dataset.tab = t.id;
      el.title = v.attention ? `${v.title} (waiting for your approval)` : v.title;
      el.tabIndex = 0;
      el.setAttribute('role', 'tab');
      el.setAttribute('aria-selected', String(t.id === g.active));
      const close = this.#button('lsai-tab-close', '', 'Close this tab', () => this.#closeTab(t.id));
      close.appendChild(icon(this.#doc, 'close', 12));
      el.append(this.#h('span', 'lsai-tab-label', v.title), close);
      el.addEventListener('pointerdown', (e) => this.#pressTab(e, t));
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target === el) this.#showTab(t.id);
      });
      strip.appendChild(el);
    }
    const add = this.#button('lsai-tab-new', '', 'New chat in a new tab', () => this.#newTab(g.id));
    add.appendChild(icon(this.#doc, 'plus', 14));
    strip.appendChild(add);
    return strip;
  }

  #nodeEl(n: LayoutNode, path = ''): HTMLElement {
    if (n.kind === 'split') {
      const el = this.#h('div', `lsai-split lsai-split-${n.dir}`);
      const a = this.#nodeEl(n.a, `${path}a`);
      const b = this.#nodeEl(n.b, `${path}b`);
      this.#share(a, b, n.ratio);
      const sash = this.#h('div', 'lsai-sash');
      sash.title = 'Drag to resize, double-click for half and half';
      sash.addEventListener('pointerdown', (e) => this.#pressSash(e, sash, el, a, b, n, path));
      sash.addEventListener('dblclick', () => {
        if (this.#layout) this.#commit(setRatio(this.#layout, path, 0.5));
      });
      el.append(a, sash, b);
      return el;
    }
    const el = this.#h('div', 'lsai-group');
    el.dataset.group = n.id;
    const strip = this.#strip(n);
    this.#strips.set(n.id, strip);
    const body = this.#h('div', 'lsai-group-body');
    for (const t of n.tabs) body.appendChild(this.#view(t).root);
    el.append(strip, body);
    return el;
  }

  #share(a: HTMLElement, b: HTMLElement, ratio: number): void {
    a.style.flex = `${ratio} 1 0`;
    b.style.flex = `${1 - ratio} 1 0`;
  }

  /** Follows the pointer on the elements themselves, so the chats aren't rebuilt while you drag. */
  #pressSash(e: PointerEvent, sash: HTMLElement, box: HTMLElement, a: HTMLElement, b: HTMLElement, split: Split, path: string): void {
    if (e.button !== 0) return;
    e.preventDefault();
    sash.setPointerCapture(e.pointerId);
    let ratio: number | null = null;
    const move = (ev: PointerEvent): void => {
      const r = box.getBoundingClientRect();
      ratio = clampRatio(split.dir === 'row' ? (ev.clientX - r.left) / r.width : (ev.clientY - r.top) / r.height);
      this.#share(a, b, ratio);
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
    const views = [...this.#views.values()];
    const typing = views.find((v) => v.focused);
    for (const v of views) v.keepScroll();
    // First, so the tab rows drawn below show what being seen changed.
    for (const g of groups(layout)) for (const t of g.tabs) this.#view(t).setVisible(t.id === g.active);
    this.#strips.clear();
    this.#els.area.replaceChildren(this.#nodeEl(layout));
    for (const v of views) v.restoreScroll();
    typing?.focus();
    this.#fillChats();
  }

  #save(): void {
    const text = JSON.stringify(this.#layout);
    if (text === this.#savedLayout) return;
    this.#savedLayout = text;
    this.#d.prefs.set({ layout: text });
  }

  /** Only the tab you're in looks selected: the others show which chat is open in their split, no more. */
  #markFocus(): void {
    for (const el of this.#els.area.querySelectorAll<HTMLElement>('.lsai-tab')) el.classList.toggle('lsai-focus', el.dataset.tab === this.#focusTab);
  }

  /** A tab's title, state or model changed: repaint the rows without touching the chats. A row that reads the same is left alone. */
  #changed(): void {
    const layout = this.#layout;
    if (!layout) return;
    for (const g of groups(layout)) {
      const old = this.#strips.get(g.id);
      if (!old) continue;
      const strip = this.#strip(g);
      if (strip.isEqualNode(old)) continue;
      old.replaceWith(strip);
      this.#strips.set(g.id, strip);
    }
    for (const v of this.#views.values()) this.#paintDraft(v);
    this.#fillChats();
    this.#save();
  }

  #commit(layout: LayoutNode): void {
    this.#layout = layout;
    this.#render();
    this.#save();
  }

  /** Every tab of a split is already in place, so this only changes which one shows. Nothing else is touched. */
  #showTab(id: string): void {
    if (!this.#layout) return;
    this.#focusTab = id;
    const layout = activate(this.#layout, id);
    this.#layout = layout;
    for (const g of groups(layout)) for (const t of g.tabs) this.#view(t).setVisible(t.id === g.active);
    this.#changed();
    this.#views.get(id)?.focus();
  }

  #newTab(groupId: string, chatId: string | null = null): void {
    if (!this.#layout) return;
    const tab: Tab = { id: newId(), chatId };
    this.#focusTab = tab.id;
    this.#commit(addTab(this.#layout, groupId, tab));
    this.#views.get(tab.id)?.focus();
  }

  async #openChat(id: string): Promise<void> {
    const layout = this.#layout;
    if (!layout) return;
    const open = allTabs(layout).find((t) => t.chatId === id);
    if (open) return this.#showTab(open.id);
    const g = this.#focusGroup(layout);
    const shown = this.#views.get(g.active);
    if (!shown?.unused) return this.#newTab(g.id, id);
    await shown.openChat(id, this.#chats.find((c) => c.id === id)?.title ?? 'Chat');
    this.#changed();
  }

  /** The chat stays in the list, and a reply still running carries on in the bridge. */
  #closeTab(id: string): void {
    if (!this.#layout) return;
    const next = closeTab(this.#layout, id);
    this.#views.get(id)?.destroy();
    this.#views.delete(id);
    const layout = next ?? newGroup(newId(), { id: newId(), chatId: null });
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
    const others = [...strip.querySelectorAll<HTMLElement>('.lsai-tab')].filter((t) => t.dataset.tab !== tabId);
    const index = others.filter((t) => {
      const r = t.getBoundingClientRect();
      return x > r.left + r.width / 2;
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
      this.#commit(moveTab(this.#layout, tab.id, drop.groupId, drop.zone, newId(), drop.index));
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
