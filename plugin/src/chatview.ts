import type { BridgeClient, ConnState } from './bridge';
import { ChangeCards, COLLAPSE_MS } from './changes';
import { openChatConfig } from './chatconfig';
import { icon } from './icons';
import type { IconName } from './icons';
import { effortRows, EFFORT_LABEL, modelRows, openMenu, picker } from './menu';
import { shortLabel } from './pluginsettings';
import type { MenuRow, ModelChoice, Picker } from './menu';
import type { Tab } from './layout';
import { renderMarkdown } from './render';
import type { Usage } from './usage';
import { VOICE_CHAT_ID } from './types';
import type { AutoApprove, BridgeEvent, ChatMeta, ChatOptions, ChatState, EditorPort, Effort, Job, ModelInfo, Prefs, ProviderInfo, ShareState, StoredMessage } from './types';

/**
 * One chat, in one tab: its own model pickers, messages, composer and event stream, so several
 * can run side by side. Built with createElement/textContent only (see render.ts for the rules).
 * A hidden tab follows nothing unless a reply is running, so open tabs don't hold connections.
 */

export type ViewDeps = {
  doc: Document;
  /** null when the bridge URL/token isn't configured yet. */
  bridge: BridgeClient | null;
  editor: EditorPort;
  prefs: { get: () => Prefs; set: (p: Partial<Prefs>) => void };
  providers: () => ProviderInfo[];
  /** Something the tab row shows changed, or something worth saving. */
  onChange: () => void;
  onFocus: () => void;
  onChatCreated: (chat: ChatMeta) => void;
  onConn: (s: ConnState) => void;
  onError: (err: unknown) => void;
  /** What claude said about your plan's limit. */
  onUsage: (u: Usage) => void;
  /** False when there are no usage credits, as far as is known. */
  credits: () => boolean;
  /** A shared preference changed here (page chip), so the other views follow. */
  onPrefs: () => void;
  onBridgeRestart: () => void;
  /** The built-in rules, on the Global prompt page. */
  openRules: () => void;
};

type Live = {
  turnId: string | undefined;
  root: HTMLElement;
  body: HTMLElement;
  /** Tool steps: a group that folds to "Worked for 12s · 4 steps" once the reply is done. */
  steps: HTMLElement;
  stepsHead: HTMLButtonElement;
  stepsBody: HTMLElement;
  /** You opened or closed the steps yourself: don't fold them for you. */
  stepsTouched: boolean;
  /** Changes go here, so a reply reads after what it did. */
  slot: HTMLElement;
  /** "Working for 12s" while there's nothing else to look at. */
  status: HTMLElement;
  /** What's happening, or null to say nothing. */
  word: string | null;
  timed: boolean;
  startedAt: number;
  timer: ReturnType<typeof setInterval> | undefined;
  foot: HTMLElement;
  label: string;
  text: string;
  stepRows: Map<string, { row: HTMLElement; text: HTMLElement; rest: string }>;
};

/** A change shows as its own line, so a step for it would only say the same thing twice. */
function showsAsChange(name: string): boolean {
  return /^(insert|update|remove|create|remember|forget)/.test(name);
}

const STEP_VERBS: Record<string, string> = { reading: 'Read', searching: 'Search', listing: 'List', finding: 'Find', asking: 'Ask', proposing: 'Propose', saving: 'Save', updating: 'Update', removing: 'Remove' };

/** 'reading page "X"' → Read, page "X": what kind of step, then what it was about. */
export function stepWords(label: string): { verb: string; rest: string } {
  const [first = '', ...rest] = label.split(' ');
  return { verb: STEP_VERBS[first] ?? `${first.charAt(0).toUpperCase()}${first.slice(1)}`, rest: rest.join(' ') };
}

const USAGE_PAGE = 'https://claude.ai/settings/usage';

function seconds(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
}

/** What goes with a message. Only Claude has the rest: its backup model means nothing to anyone else. */
function sentOptions({ web: _web, ...rest }: ChatOptions, provider: string): Omit<ChatOptions, 'web'> | null {
  if (provider === 'claude') return rest;
  return rest.auto ? { auto: rest.auto } : null;
}

export class ChatView {
  readonly root: HTMLElement;
  readonly tab: Tab;
  #d: ViewDeps;
  #doc: Document;
  #els!: {
    model: Picker;
    effort: Picker;
    log: HTMLElement;
    draft: HTMLElement;
    banner: HTMLElement;
    share: HTMLElement;
    chips: HTMLElement;
    page: HTMLElement;
    web: HTMLButtonElement;
    fast: HTMLButtonElement;
    config: HTMLButtonElement;
    input: HTMLTextAreaElement;
    send: HTMLButtonElement;
    stop: HTMLButtonElement;
  };
  #choice: ModelChoice | null = null;
  #effort: Effort = 'auto';
  /** The provider last picked, to tell when a pick changed it. */
  #providerShown = '';
  #title: string;
  #epoch: string | null = null;
  /** The last event drawn here, to tell if a chat changed while it was out of view. */
  #seq = -1;
  /** Only the latest load counts: an older one may answer after it. */
  #loading = 0;
  #unsub: (() => void) | null = null;
  #live: Live | null = null;
  #busy = false;
  #visible = false;
  #attention = false;
  #scrollTop: number | null = null;
  #page: { uuid: string; title: string; kind: 'page' | 'block' } | null = null;
  #pinned = new Map<string, string>();
  #changes: ChangeCards;
  #destroyed = false;
  /** The @ai draft this chat holds, if it's still waiting. */
  #draftId: string | null = null;
  /** What Fast mode costs, said once: turning it on again moves this, not adds to it. */
  #fastNote: HTMLElement | null = null;
  /** The share question is open: nothing can be sent until it's answered. */
  #asking = false;
  /** A share check that had to wait for the reply to end. */
  #shareLater = false;
  #shareCheck = 0;

  constructor(tab: Tab, title: string, deps: ViewDeps) {
    this.tab = tab;
    this.#title = title;
    this.#d = deps;
    this.#doc = deps.doc;
    this.root = this.#h('div', 'lsai-view');
    this.root.hidden = true;
    this.#changes = new ChangeCards({ doc: deps.doc, bridge: () => this.#d.bridge, onChange: () => this.#scroll(true) });
    this.#build();
  }

  get title(): string {
    return this.#title;
  }

  get busy(): boolean {
    return this.#busy;
  }

  /** A card is waiting in a tab you aren't looking at. */
  get attention(): boolean {
    return this.#attention;
  }

  /** Nothing here yet, so opening a chat can use this tab. */
  get unused(): boolean {
    return this.tab.chatId === null && !this.#busy && this.#els.input.value.trim() === '';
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
    b.appendChild(icon(this.#doc, name));
    return b;
  }

  #build(): void {
    const model = picker(this.#doc, 'lsai-pill lsai-model', 'Model', () => modelRows(this.#d.providers(), this.#choice, (c) => this.#setModel(c)));
    const effort = picker(this.#doc, 'lsai-pill lsai-effort', 'Effort', () => effortRows(this.#modelInfo(), this.#effort, (e) => this.#setEffort(e)), 'Effort: ');

    const log = this.#h('div', 'lsai-log');
    log.setAttribute('aria-live', 'polite');

    const foot = this.#h('div', 'lsai-foot');
    const draft = this.#h('div', 'lsai-draft');
    draft.hidden = true;
    const banner = this.#h('div', 'lsai-banner');
    banner.hidden = true;
    const share = this.#h('div', 'lsai-share');
    share.hidden = true;
    const composer = this.#h('div', 'lsai-composer');
    const chips = this.#h('div', 'lsai-chips');
    const input = this.#h('textarea', 'lsai-input');
    input.rows = 2;
    input.placeholder = 'How can I help you today?';
    input.addEventListener('input', () => this.#updateSend());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        void this.send();
      } else if (e.key === 'Escape') {
        input.blur();
      }
    });
    const actions = this.#h('div', 'lsai-actions');
    const plus = this.#iconButton('lsai-round lsai-plus', 'plus', 'Web search and saving this chat', () => openMenu(plus, this.#plusRows()));
    const config = this.#iconButton('lsai-round lsai-chat-config', 'settings', 'Settings for this chat', () => void this.#openConfig());
    const web = this.#iconButton('lsai-pill lsai-web', 'globe', 'Web search is on: Claude may search the internet for your messages. Click to turn off.', () => this.#setWeb(false));
    web.appendChild(this.#h('span', undefined, 'Web'));
    web.hidden = true;
    const gap = this.#h('span', 'lsai-gap');
    const fast = this.#iconButton('lsai-round lsai-fast', 'bolt', 'Fast mode: up to 2.5× faster, paid from your usage credits at higher rates, not from your plan', () => this.#setFast(this.#options().fast !== true));
    fast.setAttribute('aria-pressed', 'false');
    const send = this.#iconButton('lsai-send', 'up', 'Send (Enter). Shift+Enter makes a new line.', () => void this.send());
    const stop = this.#iconButton('lsai-stop', 'stop', 'Stop the reply', () => void this.#stop());
    stop.hidden = true;
    actions.append(plus, config, web, gap, fast, stop, send);
    composer.append(chips, input, actions);

    const under = this.#h('div', 'lsai-under');
    const page = this.#h('div', 'lsai-under-page');
    const settings = this.#iconButton('lsai-icon lsai-open-settings', 'settings', 'Settings', () =>
      openMenu(settings, [
        { kind: 'item', label: 'Plugin settings', value: 'plugin', name: 'settings', title: 'Models, changes, @ai and the keyboard', pick: () => this.#d.editor.openPluginSettings() },
        { kind: 'item', label: 'Built-in rules', value: 'rules', name: 'pencil', title: 'What the AI is told first in every chat', pick: () => this.#d.openRules() },
      ]),
    );
    under.append(page, this.#h('span', 'lsai-gap'), model.root, effort.root, settings);
    foot.append(draft, share, banner, composer, under);

    this.root.addEventListener('pointerdown', () => this.#d.onFocus());
    this.root.addEventListener('focusin', () => this.#d.onFocus());
    this.root.append(log, foot);
    this.#els = { model, effort, log, draft, banner, share, chips, page, web, fast, config, input, send, stop };
    this.#renderChips();
    this.#updateSend();
  }

  // ---------- the + menu and this chat's settings ----------

  #plusRows(): MenuRow[] {
    const rows: MenuRow[] = [];
    if (this.#canSearch()) {
      rows.push({ kind: 'item', label: 'Web search', name: 'globe', toggle: true, on: this.#options().web === true, title: 'Lets Claude search the internet for your messages', pick: () => this.#setWeb(this.#options().web !== true) });
    }
    rows.push({ kind: 'item', label: 'Save chat to a page', name: 'save', title: 'Puts this chat in your notes, one block per message. A card asks first.', disabled: !this.tab.chatId || this.#busy, pick: () => void this.#save() });
    return rows;
  }

  /** What this chat has set, or the defaults until it has. */
  #options(): ChatOptions {
    return this.tab.options ?? this.#d.prefs.get().options ?? {};
  }

  #setWeb(on: boolean): void {
    this.tab.options = { ...this.#options(), web: on };
    this.#updateWeb();
    this.#d.onChange();
  }

  /** It spends real money, so turning it on says so. It's never a default. */
  #setFast(on: boolean): void {
    this.tab.options = { ...this.#options(), fast: on };
    this.#updateWeb();
    this.#d.onChange();
    this.#fastNote?.remove();
    this.#fastNote = null;
    if (!on) return;
    const text = this.#d.credits()
      ? 'Fast mode is on for this chat. It\'s paid from your usage credits at higher rates, even with plan usage left, and the next message pays that rate for the whole chat so far.'
      : "Fast mode is on, but you have no usage credits, so replies stay at normal speed.";
    this.#fastNote = this.#h('div', 'lsai-notice', text);
    this.#els.log.appendChild(this.#fastNote);
    this.#scroll(true);
  }

  async #openConfig(): Promise<void> {
    const host = this.root.closest<HTMLElement>('#lsai-panel');
    if (!host || !this.#choice) return;
    // Where the chat's own boxes start from: what it follows now.
    const global = (await this.#d.bridge?.settings().catch(() => null))?.autoApprove;
    const none: AutoApprove = { writes: false, edits: false, deletes: false };
    const apply = (c: ChatOptions): void => {
      this.tab.options = c;
      this.#d.onChange();
    };
    openChatConfig({
      doc: this.#doc,
      host,
      claude: this.#providerId() === 'claude',
      models: this.#d.providers().find((p) => p.id === this.#providerId())?.models ?? [],
      model: this.#modelId(),
      value: this.#options(),
      globalAuto: global ?? none,
      apply,
      makeDefault: (c) => {
        apply(c);
        // Web search and fast mode aren't in that window, and this chat's own boxes are its own.
        const { web: _thisChat, fast: _neverDefault, auto: _chatOnly, ...rest } = c;
        const { web } = this.#d.prefs.get().options ?? {};
        this.#d.prefs.set({ options: { ...rest, ...(web !== undefined ? { web } : {}) } });
      },
    });
  }

  async #save(): Promise<void> {
    const b = this.#d.bridge;
    const id = this.tab.chatId;
    if (!b || !id) return;
    try {
      const { messages } = await b.saveChat(id);
      if (messages === 0) this.#els.log.appendChild(this.#h('div', 'lsai-notice', 'Nothing new to save.'));
    } catch (err) {
      this.#els.log.appendChild(this.#h('div', 'lsai-error', `Could not save: ${(err as Error).message}`));
    }
    this.#scroll(true);
  }

  /** Remembered per tab, and as the starting point for new tabs. */
  #picked(): void {
    this.tab.provider = this.#providerId();
    this.tab.model = this.#modelId();
    this.tab.effort = this.#effort;
    this.#d.onChange();
  }

  // ---------- lifecycle ----------

  /** Draws the chat. What's there stays until the new state has arrived, so it never flashes empty. */
  async load(ready?: ChatState): Promise<void> {
    this.#release();
    const run = ++this.#loading;
    const id = this.tab.chatId;
    const b = this.#d.bridge;
    if (!id || !b) {
      this.#els.log.replaceChildren();
      this.#changes.clear();
      this.#setBusy(false);
      return;
    }
    let state = ready;
    if (!state) {
      try {
        state = await b.chat(id);
      } catch (err) {
        this.#d.onError(err);
        return;
      }
    }
    if (this.#destroyed || run !== this.#loading || this.tab.chatId !== id) return;
    this.#els.log.replaceChildren();
    this.#changes.clear();
    this.#setBusy(false);
    this.#title = state.chat.title;
    // A chat opened from the list continues on the model it last used.
    if (!this.tab.provider && state.chat.provider) {
      this.tab.provider = state.chat.provider;
      if (state.chat.model) this.tab.model = state.chat.model;
      if (state.chat.effort) this.tab.effort = state.chat.effort;
      if (state.chat.options) this.tab.options = state.chat.options;
      this.fillProviders();
    }
    this.#epoch = state.epoch;
    this.#seq = state.lastSeq;
    this.#els.log.replaceChildren();
    state.messages.forEach((m, i) => this.#renderStored(m, state.messages[i - 1]));
    if (state.busy) {
      // Reopened while a reply is running: keep Stop available and say what it's waiting for.
      this.#setBusy(true);
      const waiting = (state.approvals ?? []).length > 0;
      // A card says that for itself.
      this.#say(this.#ensureLive(undefined), waiting ? null : 'Working');
    }
    for (const a of state.approvals ?? []) this.#changes.show(a, this.#live?.slot ?? this.#els.log);
    this.#scroll(true);
    if (id === VOICE_CHAT_ID) this.#changes.focusWaiting();
    this.#unsub = b.subscribe(id, state.lastSeq, (ev) => this.#onEvent(id, ev), (s) => this.#d.onConn(s));
    this.#d.onChange();
    void this.#checkShare();
  }

  /** Back in view. The chat is still drawn here, so unless something happened meanwhile only the stream starts again. */
  async #resume(): Promise<void> {
    const b = this.#d.bridge;
    const id = this.tab.chatId;
    if (!b || !id) return;
    const run = ++this.#loading;
    let state: ChatState;
    try {
      state = await b.chat(id);
    } catch (err) {
      this.#d.onError(err);
      return;
    }
    if (this.#destroyed || run !== this.#loading || this.tab.chatId !== id || !this.#visible) return;
    if (state.busy || state.epoch !== this.#epoch || state.lastSeq !== this.#seq) return this.load(state);
    this.#unsub = b.subscribe(id, state.lastSeq, (ev) => this.#onEvent(id, ev), (s) => this.#d.onConn(s));
  }

  /** Puts a chat into this tab. */
  async openChat(chatId: string, title: string): Promise<void> {
    this.tab.chatId = chatId;
    delete this.tab.provider;
    delete this.tab.options;
    this.#title = title;
    await this.load();
  }

  #release(): void {
    this.#unsub?.();
    this.#unsub = null;
    clearInterval(this.#live?.timer);
    this.#live = null;
  }

  setVisible(visible: boolean): void {
    if (this.#visible === visible) return;
    this.#visible = visible;
    this.root.hidden = !visible;
    if (visible) {
      this.#attention = false;
      if (!this.#unsub) void this.#resume();
      else this.#scroll(true);
    } else if (!this.#busy) {
      this.#release();
    }
  }

  /** Moving a view in the DOM resets its scroll position. One at the bottom stays there, even in a smaller pane. */
  keepScroll(): void {
    if (!this.#visible) this.#scrollTop = null;
    else this.#scrollTop = this.#nearBottom() ? this.#els.log.scrollHeight : this.#els.log.scrollTop;
  }

  restoreScroll(): void {
    if (this.#scrollTop !== null) this.#els.log.scrollTop = this.#scrollTop;
    this.#scrollTop = null;
  }

  destroy(): void {
    this.#destroyed = true;
    clearInterval(this.#live?.timer);
    this.#unsub?.();
    this.#changes.clear();
  }

  focus(): void {
    this.#els.input.focus();
  }

  /** ⌘↩ on a card. False if none is waiting. */
  applyCard(): boolean {
    return this.#changes.applyWaiting();
  }

  get focused(): boolean {
    return this.#doc.activeElement === this.#els.input;
  }

  setPage(page: { uuid: string; title: string; kind: 'page' | 'block' } | null): void {
    this.#page = page;
    this.#renderChips();
  }

  pin(blocks: { uuid: string; title: string }[]): void {
    for (const b of blocks) this.#pinned.set(b.uuid, b.title);
    this.#renderChips();
  }

  /** An @ai reply that isn't in your notes yet: it can be applied from here too. */
  setDraft(job: Job | null, decide: (d: 'apply' | 'reject') => Promise<void>): void {
    if ((job?.id ?? null) === this.#draftId) return;
    this.#draftId = job?.id ?? null;
    const { draft } = this.#els;
    draft.hidden = job === null;
    if (!job) return draft.replaceChildren();
    const text = this.#h('span', 'lsai-draft-text', "This reply isn't in your notes yet.");
    const answer = (d: 'apply' | 'reject'): void => {
      for (const b of buttons) b.disabled = true;
      decide(d).catch((err: unknown) => {
        text.textContent = (err as Error).message;
        for (const b of buttons) b.disabled = false;
      });
    };
    const buttons = [this.#button('lsai-reject', 'Reject', 'Throw this draft away', () => answer('reject')), this.#button('lsai-apply', 'Apply', 'Save this as a reply to your note', () => answer('apply'))];
    draft.replaceChildren(text, ...buttons);
  }

  /** News about your plan, above the box. */
  setBanner(text: string | null, close: () => void): void {
    const { banner } = this.#els;
    banner.hidden = text === null;
    if (text === null) return banner.replaceChildren();
    const view = this.#button('lsai-linkbtn', 'View usage', 'Open your usage on claude.ai', () => this.#d.editor.openExternal(USAGE_PAGE));
    banner.replaceChildren(this.#h('span', 'lsai-banner-text', text), view, this.#iconButton('lsai-icon lsai-banner-close', 'close', 'Hide this until it changes', close));
  }

  /** The page chip is one choice for all tabs. */
  refreshPrefs(): void {
    this.#renderChips();
    this.#updateWeb();
  }

  // ---------- pickers ----------

  /** This tab's model, or the default until it has one. */
  fillProviders(): void {
    const list = this.#d.providers();
    const prefs = this.#d.prefs.get();
    const provider = list.find((p) => p.id === (this.tab.provider ?? prefs.provider)) ?? list[0];
    const pick = provider?.models.find((m) => m.id === (this.tab.model ?? prefs.model)) ?? provider?.models[0];
    this.#choice = provider && pick ? { provider: provider.id, model: pick.id } : null;
    this.#providerShown = provider?.id ?? '';
    this.#showModel();
  }

  #setModel(c: ModelChoice): void {
    this.#choice = c;
    this.tab.provider = c.provider;
    this.tab.model = c.model;
    this.#showModel();
    this.#picked();
    if (c.provider !== this.#providerShown) void this.#checkShare();
    this.#providerShown = c.provider;
  }

  #setEffort(e: Effort): void {
    this.tab.effort = e;
    this.#showModel();
    this.#picked();
  }

  #showModel(): void {
    const info = this.#modelInfo();
    this.#els.model.set(info?.label ?? '', this.#choice ? `${this.#choice.provider}/${this.#choice.model}` : '');
    const offered = info?.efforts ?? ['auto'];
    const want = this.tab.effort as Effort | undefined;
    this.#effort = offered.includes(want as Effort) ? (want as Effort) : (offered[0] ?? 'auto');
    this.#els.effort.set(EFFORT_LABEL[this.#effort], this.#effort);
    this.#updateWeb();
  }

  #providerId(): string {
    return this.#choice?.provider ?? '';
  }

  #modelId(): string {
    return this.#choice?.model ?? '';
  }

  #modelInfo(): ModelInfo | undefined {
    return this.#d.providers().find((x) => x.id === this.#providerId())?.models.find((x) => x.id === this.#modelId());
  }

  #canSearch(): boolean {
    return this.#d.providers().find((x) => x.id === this.#providerId())?.webSearch === true;
  }

  /** The Web mark shows while it's on, for a provider that can search. */
  #updateWeb(): void {
    this.#els.web.hidden = !(this.#canSearch() && this.#options().web === true);
    const { fast } = this.#els;
    fast.hidden = !this.#canFast();
    const on = this.#canFast() && this.#options().fast === true;
    fast.classList.toggle('lsai-on', on);
    fast.setAttribute('aria-pressed', String(on));
  }

  /** The one model with a fast mode, as in bridge/src/providers/claude-cli.ts. */
  #canFast(): boolean {
    return this.#providerId() === 'claude' && this.#modelId() === 'opus';
  }

  // ---------- sharing a chat with a new model ----------

  /** Asks, if the model just picked hasn't seen what's in this chat. The bridge keeps it from the model until you say yes. */
  async #checkShare(): Promise<void> {
    const b = this.#d.bridge;
    const id = this.tab.chatId;
    const provider = this.#providerId();
    const check = ++this.#shareCheck;
    this.#closeShare();
    if (!b || !id || !provider) return;
    if (this.#busy) {
      this.#shareLater = true;
      return;
    }
    let state: ShareState;
    try {
      state = await b.shareState(id, provider);
    } catch {
      return; // The bridge shares nothing by itself, so no question is safe.
    }
    if (check === this.#shareCheck && state.ask && !this.#destroyed) this.#askShare(id, provider, state);
  }

  #askShare(id: string, providerId: string, state: ShareState): void {
    const info = this.#d.providers().find((p) => p.id === providerId);
    const name = info ? shortLabel(info) : providerId;
    const n = state.unseen;
    const text = this.#h(
      'div',
      'lsai-share-text',
      `Share this chat with ${name}? It hasn't seen ${n} earlier message${n === 1 ? '' : 's'}.${state.local ? ` ${n === 1 ? 'It' : 'They'} may quote your #private notes.` : ''}`,
    );
    const answer = async (yes: boolean): Promise<void> => {
      for (const x of buttons) x.disabled = true;
      try {
        await this.#d.bridge?.share(id, providerId, yes);
        this.#closeShare();
        this.focus();
      } catch (err) {
        text.textContent = `Could not save your answer: ${(err as Error).message}`;
        for (const x of buttons) x.disabled = false;
      }
    };
    const buttons = [
      this.#button('lsai-btn2', 'No', `Keep the earlier messages from ${name}`, () => void answer(false)),
      this.#button('lsai-primary', 'Yes', `Send the earlier messages to ${name}`, () => void answer(true)),
    ];
    const row = this.#h('div', 'lsai-actions');
    row.append(...buttons);
    this.#els.share.replaceChildren(text, row);
    this.#els.share.hidden = false;
    this.#asking = true;
    this.#updateSend();
  }

  #closeShare(): void {
    this.#els.share.hidden = true;
    this.#els.share.replaceChildren();
    this.#asking = false;
    this.#updateSend();
  }

  // ---------- context chips ----------

  #renderChips(): void {
    const c = this.#els.chips;
    c.replaceChildren();
    this.#els.page.replaceChildren();
    const includePage = this.#d.prefs.get().includePage !== false;
    if (this.#page) {
      const what = this.#page.kind === 'block' ? 'zoomed-in block' : 'page';
      const b = this.#iconButton(`lsai-pill lsai-ctx${includePage ? ' lsai-on' : ''}`, 'page', includePage ? `This ${what} is sent as context (click to stop)` : `Click to send this ${what} as context`, () => {
        this.#d.prefs.set({ includePage: !includePage });
        this.#d.onPrefs();
      });
      b.appendChild(this.#h('span', undefined, this.#page.title.slice(0, 50) || what));
      b.setAttribute('aria-pressed', String(includePage));
      this.#els.page.appendChild(b);
    }
    for (const [uuid, title] of this.#pinned) {
      const b = this.#button('lsai-pinned', `▦ ${title.slice(0, 40) || 'block'}  ×`, 'Pinned block (click to remove)', () => {
        this.#pinned.delete(uuid);
        this.#renderChips();
      });
      c.appendChild(b);
    }
  }

  // ---------- messages ----------

  /** "Opus 5.5", or "gemma4:12b · local": the local ones are worth saying. */
  #modelLabel(provider: string | undefined, model: string | undefined): string {
    const p = this.#d.providers().find((x) => x.id === provider);
    const label = p?.models.find((x) => x.id === model)?.label ?? model ?? provider ?? '';
    return p?.locality === 'local' ? `${label} · local` : label;
  }

  /** The quiet line under a reply. */
  #fillFoot(foot: HTMLElement, parts: string[], text: string, fast: boolean): void {
    foot.replaceChildren();
    if (fast) foot.appendChild(icon(this.#doc, 'bolt', 12));
    foot.appendChild(this.#h('span', undefined, parts.filter(Boolean).join(' · ')));
    if (text === '') return;
    const copy = this.#iconButton('lsai-copy', 'copy', 'Copy this reply', () => {
      void this.#doc.defaultView?.navigator.clipboard?.writeText(text).then(() => {
        copy.replaceChildren(icon(this.#doc, 'check', 13));
        setTimeout(() => copy.replaceChildren(icon(this.#doc, 'copy', 13)), 1200);
      });
    });
    copy.replaceChildren(icon(this.#doc, 'copy', 13));
    foot.appendChild(copy);
  }

  /** What you wrote: a box that stays in view while you read the answer to it. A long one opens on a click. */
  #renderUser(text: string, ts: number, fresh = false): void {
    const time = this.#h('div', 'lsai-time', new Date(ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }));
    // Only what you just sent rises in, and only once: an animation runs again whenever an element is put back.
    const box = this.#h('div', `lsai-msg lsai-user${fresh ? ' lsai-new' : ''}`, text);
    box.addEventListener('animationend', () => box.classList.remove('lsai-new'), { once: true });
    box.addEventListener('click', () => {
      if (box.classList.contains('lsai-long') && !this.#doc.getSelection()?.toString()) box.classList.toggle('lsai-open');
    });
    this.#els.log.append(time, box);
    box.classList.toggle('lsai-long', box.scrollHeight > box.clientHeight + 2);
  }

  #renderStored(m: StoredMessage, before: StoredMessage | undefined): void {
    const text = m.parts.filter((p): p is { type: 'text'; text: string } => p.type === 'text').map((p) => p.text).join('');
    if (m.role === 'user') return this.#renderUser(m.meta?.display ?? text, m.ts);
    const box = this.#h('div', 'lsai-msg lsai-assistant');
    const body = this.#h('div', 'lsai-body');
    body.appendChild(renderMarkdown({ doc: this.#doc, editor: this.#d.editor }, text));
    const foot = this.#h('div', 'lsai-reply-foot');
    const stopped = m.meta?.stopReason && m.meta.stopReason !== 'end' ? m.meta.stopReason : '';
    this.#fillFoot(foot, [this.#modelLabel(m.meta?.provider, m.meta?.model), before?.role === 'user' ? seconds(m.ts - before.ts) : '', stopped], text, m.meta?.fast === true);
    box.append(body, foot);
    this.#els.log.appendChild(box);
  }

  // ---------- sending ----------

  async send(): Promise<void> {
    const b = this.#d.bridge;
    const text = this.#els.input.value.trim();
    if (!b || !text || this.#busy || this.#asking) return;
    const provider = this.#providerId();
    const model = this.#modelId();
    if (!provider || !model) return;
    this.#setBusy(true);
    try {
      if (!this.tab.chatId) {
        const chat = await b.createChat(text.slice(0, 60));
        this.tab.chatId = chat.id;
        this.#title = chat.title;
        this.#d.onChatCreated(chat);
        this.#els.log.replaceChildren();
        this.#unsub = b.subscribe(chat.id, 0, (ev) => this.#onEvent(chat.id, ev), (s) => this.#d.onConn(s));
      }
      const includePage = this.#d.prefs.get().includePage !== false;
      this.#renderUser(text, Date.now(), true);
      this.#scroll(true);
      this.#els.input.value = '';
      this.#updateSend();
      this.#picked();
      const options = sentOptions(this.#options(), provider);
      await b.send(this.tab.chatId, {
        text,
        provider,
        model,
        effort: this.#effort,
        context: {
          ...(includePage && this.#page ? { pageUuid: this.#page.uuid } : {}),
          blockUuids: [...this.#pinned.keys()],
        },
        ...(!this.#els.web.hidden ? { web: true } : {}),
        ...(options ? { options } : {}),
      });
    } catch (err) {
      this.#setBusy(false);
      this.#els.input.value = text;
      this.#els.log.appendChild(this.#h('div', 'lsai-error', `Could not send: ${(err as Error).message}`));
      this.#scroll(true);
    }
  }

  async #stop(): Promise<void> {
    if (this.tab.chatId) await this.#d.bridge?.cancel(this.tab.chatId).catch(() => undefined);
  }

  #setBusy(busy: boolean): void {
    if (this.#busy !== busy) {
      this.#busy = busy;
      this.#d.onChange();
    }
    this.#els.stop.hidden = !busy;
    this.#els.send.hidden = busy;
    this.#updateSend();
  }

  #updateSend(): void {
    this.#els.send.disabled = this.#busy || this.#asking || this.#els.input.value.trim() === '';
  }

  // ---------- streaming ----------

  #ensureLive(turnId: string | undefined): Live {
    if (this.#live && (turnId === undefined || this.#live.turnId === undefined || this.#live.turnId === turnId)) {
      if (turnId !== undefined) this.#live.turnId = turnId;
      return this.#live;
    }
    const root = this.#h('div', 'lsai-msg lsai-assistant lsai-streaming lsai-new');
    root.addEventListener('animationend', (e) => {
      if (e.target === root) root.classList.remove('lsai-new');
    });
    const steps = this.#h('div', 'lsai-steps');
    const stepsBody = this.#h('div', 'lsai-steps-body');
    const stepsHead = this.#button('lsai-steps-head', '', 'Show or hide the steps', () => {
      live.stepsTouched = true;
      steps.classList.toggle('lsai-collapsed');
    });
    stepsHead.hidden = true;
    steps.append(stepsHead, stepsBody);
    const slot = this.#h('div', 'lsai-slot');
    const body = this.#h('div', 'lsai-body lsai-plain');
    const status = this.#h('div', 'lsai-live');
    const foot = this.#h('div', 'lsai-reply-foot');
    root.append(steps, slot, body, status, foot);
    this.#els.log.appendChild(root);
    const live: Live = {
      turnId, root, body, steps, stepsHead, stepsBody, stepsTouched: false, slot, status, word: 'Working', timed: true,
      startedAt: Date.now(), timer: undefined, foot, label: this.#modelLabel(this.#providerId(), this.#modelId()), text: '', stepRows: new Map(),
    };
    live.timer = setInterval(() => this.#paintStatus(live), 1000);
    this.#paintStatus(live);
    this.#live = live;
    return live;
  }

  #paintStatus(live: Live): void {
    live.status.hidden = live.word === null;
    live.status.textContent = live.word === null ? '' : live.timed ? `${live.word} for ${seconds(Date.now() - live.startedAt)}` : live.word;
  }

  #say(live: Live, word: string | null, timed = true): void {
    live.word = word;
    live.timed = timed;
    this.#paintStatus(live);
  }

  /** Two or more steps get a head line that opens and closes them. */
  #updateSteps(live: Live, done = false): void {
    const rows = [...live.stepsBody.children].filter((r) => !r.classList.contains('lsai-as-change'));
    const n = rows.length;
    live.stepsHead.hidden = n < 2;
    if (n < 2) return;
    const bad = rows.filter((r) => r.classList.contains('lsai-fail')).length;
    const label = this.#h('span', undefined, `${done ? `Worked for ${seconds(Date.now() - live.startedAt)} · ` : ''}${n} steps${bad ? ` · ${bad} failed` : ''}`);
    live.stepsHead.replaceChildren(label, icon(this.#doc, 'chevron', 14));
  }

  #onEvent(chatId: string, ev: BridgeEvent): void {
    if (this.#destroyed || chatId !== this.tab.chatId) return;
    if (ev.type === 'log.gap' || (this.#epoch !== null && ev.epoch && ev.epoch !== this.#epoch)) {
      // The bridge restarted or events were dropped: reload the transcript.
      const waiting = this.#busy;
      this.#epoch = ev.epoch || null;
      void this.load().then(() => {
        if (waiting && !this.#busy) this.#els.log.appendChild(this.#h('div', 'lsai-notice', 'The bridge restarted, so this reply was lost. Send your message again.'));
      });
      this.#d.onBridgeRestart();
      return;
    }
    this.#epoch = ev.epoch || this.#epoch;
    if (ev.seq > 0) this.#seq = ev.seq;
    const near = this.#nearBottom();
    if (ev.type === 'approval.request' && ev.data.auto !== true && !this.#visible) {
      this.#attention = true;
      this.#d.onChange();
    }
    // Saving a chat is no reply, so its card goes in the chat itself.
    if (this.#changes.onEvent(ev, () => (ev.data.tool === 'save_chat' ? this.#els.log : this.#ensureLive(ev.turnId).slot))) {
      if (ev.type === 'approval.resolved' && this.#live) this.#say(this.#live, 'Working');
      // You were talking, so your hands may be anywhere: ⌘↩ answers it.
      if (ev.type === 'approval.request' && chatId === VOICE_CHAT_ID && this.#visible) this.#changes.focusWaiting();
      this.#scroll(near);
      return;
    }
    switch (ev.type) {
      case 'turn.start': {
        this.#setBusy(true);
        const live = this.#ensureLive(ev.turnId);
        live.label = [this.#modelLabel(String(ev.data.provider), String(ev.data.model)), ev.data.web === true ? 'web' : ''].filter(Boolean).join(' · ');
        break;
      }
      case 'text.delta': {
        const live = this.#ensureLive(ev.turnId);
        live.text += String(ev.data.text ?? '');
        live.body.textContent = live.text; // plain text while streaming; Markdown at the end
        this.#say(live, null);
        break;
      }
      case 'thinking.delta': {
        const live = this.#ensureLive(ev.turnId);
        if (!live.text) this.#say(live, 'Thinking');
        break;
      }
      case 'tool.start': {
        const live = this.#ensureLive(ev.turnId);
        const { verb, rest } = stepWords(String(ev.data.label ?? ev.data.name ?? 'working'));
        const row = this.#h('div', `lsai-step lsai-running${showsAsChange(String(ev.data.name ?? '')) ? ' lsai-as-change' : ''}`);
        const text = this.#h('span', 'lsai-step-text', rest);
        row.append(this.#h('b', 'lsai-step-verb', verb), text);
        live.stepsBody.appendChild(row);
        live.stepRows.set(String(ev.data.callId), { row, text, rest });
        this.#updateSteps(live);
        this.#say(live, 'Working');
        break;
      }
      case 'tool.end': {
        const live = this.#ensureLive(ev.turnId);
        const step = live.stepRows.get(String(ev.data.callId));
        if (step) {
          const hidden = Number(ev.data.hiddenCount ?? 0);
          step.text.textContent = ev.data.ok ? `${step.rest}${hidden > 0 ? ` · ${hidden} hidden by your privacy settings` : ''}` : `${step.rest}: ${String(ev.data.summary ?? 'failed')}`;
          step.row.classList.remove('lsai-running');
          step.row.classList.add(ev.data.ok ? 'lsai-ok' : 'lsai-fail');
          // One that failed before it got to a card has no other place to say so.
          if (!ev.data.ok) step.row.classList.remove('lsai-as-change');
          this.#updateSteps(live);
        }
        break;
      }
      case 'tool.waiting': {
        // The card says that for itself.
        this.#say(this.#ensureLive(ev.turnId), null);
        break;
      }
      case 'plan.usage':
        this.#d.onUsage(ev.data as unknown as Usage);
        break;
      case 'notice': {
        const el = this.#h('div', 'lsai-notice', String(ev.data.message ?? ''));
        if (this.#live) this.#live.root.insertBefore(el, this.#live.foot);
        else this.#els.log.appendChild(el);
        break;
      }
      case 'error': {
        const el = this.#h('div', 'lsai-error', String(ev.data.message ?? 'error'));
        if (this.#live) this.#live.root.insertBefore(el, this.#live.foot);
        else this.#els.log.appendChild(el);
        break;
      }
      case 'turn.end': {
        const live = this.#live;
        if (live) {
          live.body.classList.remove('lsai-plain');
          live.body.replaceChildren(renderMarkdown({ doc: this.#doc, editor: this.#d.editor }, live.text));
          clearInterval(live.timer);
          live.status.remove();
          live.root.classList.remove('lsai-streaming');
          // Like change groups: once the reply is done, several steps fold to their head line.
          this.#updateSteps(live, true);
          if (!live.stepsHead.hidden && !live.stepsTouched) {
            setTimeout(() => {
              if (!live.stepsTouched) live.steps.classList.add('lsai-collapsed');
            }, COLLAPSE_MS);
          }
          const reason = String(ev.data.stopReason ?? 'end');
          this.#fillFoot(live.foot, [live.label, seconds(Date.now() - live.startedAt), reason === 'end' ? '' : reason], live.text, ev.data.fast === true);
        }
        this.#live = null;
        this.#attention = false;
        this.#setBusy(false);
        if (!this.#visible) this.#release();
        if (this.#shareLater) {
          this.#shareLater = false;
          void this.#checkShare();
        }
        break;
      }
      default:
        break;
    }
    this.#scroll(near);
  }

  #nearBottom(): boolean {
    const l = this.#els.log;
    return l.scrollHeight - l.scrollTop - l.clientHeight < 80;
  }

  #scroll(force: boolean): void {
    if (force) this.#els.log.scrollTop = this.#els.log.scrollHeight;
  }
}
