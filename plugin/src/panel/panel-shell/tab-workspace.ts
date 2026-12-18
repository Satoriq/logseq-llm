import type { ChatView } from '../../chat/chat-view/index.ts';
import { setChildren, createElement } from '../../shared/dom/element.ts';
import {
  activateTab,
  addTab,
  allGroups,
  allTabs,
  closeTab,
  createTabLayoutId,
  groupOf,
  moveTab,
  newGroup,
  setRatio,
} from '../../workspace/tab-layout/index.ts';
import type { Group, LayoutNode, Tab } from '../../workspace/tab-layout/index.ts';
import { describeTab, TAB_STRIP_CLASS, TabStrip } from '../tab-strip/index.ts';
import { engineOf, showsChat } from './engines.ts';
import type { Engine } from './engines.ts';
import { PANEL_CLASS, SPLIT_CLASS } from './panel-shell-constants.ts';
import { createSplitBox } from './split-box.ts';
import { TabDrag } from './tab-drag.ts';
import { TabHover } from './tab-hover.ts';
import type { Drop } from './types.ts';

export type TabWorkspaceOptions = {
  doc: Document;
  panelRoot: HTMLElement;
  createView: (tab: Tab) => ChatView;
  /** The engine of a new tab that isn't told one. */
  preferredEngine: () => Engine;
  saveLayout: (text: string) => void;
  onClosing: (tab: Tab) => void;
  /** Tabs, their titles or their states changed. */
  onChange: () => void;
};

type NewTab = { groupId?: string; chatId?: string | null; engine?: Engine };

export function createTab(engine: Engine, chatId: string | null = null): Tab {
  return { id: createTabLayoutId(), chatId, ...(engine === 'plugin' ? { engine } : {}) };
}

/** The tabs and splits, and the chat in each of them. */
export class TabWorkspace {
  readonly root: HTMLElement;
  readonly #options: TabWorkspaceOptions;
  #layoutListeners = new AbortController();
  readonly #hover: TabHover;
  readonly #views = new Map<string, ChatView>();
  readonly #tabStrips = new Map<string, TabStrip>();
  #layout: LayoutNode | null = null;
  #savedLayout = '';
  /** The tab you were last in: new tabs and pinned blocks go there. */
  #focusTab: string | null = null;

  constructor(options: TabWorkspaceOptions) {
    this.#options = options;
    this.root = createElement(options.doc, 'div', { className: PANEL_CLASS.area });
    this.#hover = new TabHover(options.panelRoot);
  }

  get isOpen(): boolean {
    return this.#layout !== null;
  }

  get views(): ChatView[] {
    return [...this.#views.values()];
  }

  get focusedView(): ChatView | null {
    return this.#focusTab ? (this.#views.get(this.#focusTab) ?? null) : null;
  }

  viewOf(tab: Tab): ChatView | undefined {
    return this.#views.get(tab.id);
  }

  open(layout: LayoutNode): void {
    this.#layout = layout;
    this.#focusTab = allGroups(layout)[0]?.active ?? null;
    this.#render();
  }

  /** Opens the first tab of a panel that had none. */
  openWith(tab: Tab): void {
    this.open(newGroup(createTabLayoutId(), tab));
    this.#save();
    this.focusedView?.focus();
  }

  /** You went into this tab. */
  enter(tab: Tab): void {
    if (this.#focusTab === tab.id) return;

    this.#focusTab = tab.id;

    // Only the tab you're in looks selected: the others show which chat is open in their split, no more.
    for (const tabElement of this.#tabElements()) {
      tabElement.classList.toggle(TAB_STRIP_CLASS.focused, tabElement.dataset.tab === tab.id);
    }

    this.#options.onChange();
  }

  newTab({ groupId, chatId, engine }: NewTab = {}): void {
    if (!this.#layout) return;

    const tab = createTab(engine ?? this.#options.preferredEngine(), chatId);
    const group = groupId ?? this.#focusGroup(this.#layout).id;
    this.#focusTab = tab.id;
    this.#commit(addTab(this.#layout, group, tab));
    this.#views.get(tab.id)?.focus();
  }

  /** Shows a chat: in the tab that has it, in this tab while it's unused, or else in a new one. */
  async openChat(chatId: string, engine: Engine, title: string): Promise<void> {
    if (!this.#layout) return;

    const existing = allTabs(this.#layout).find((tab) => showsChat(tab, chatId, engine));

    if (existing) {
      this.showTab(existing.id);
      return;
    }

    const view = this.#views.get(this.#focusGroup(this.#layout).active);

    if (engine === 'plugin' || !view?.unused || engineOf(view.tab) !== engine) {
      this.newTab({ chatId, engine });
      return;
    }

    await view.openChat(chatId, title);
    this.refresh();
  }

  /** Every tab of a split is already in place, so this only changes which one shows. Nothing else is touched. */
  showTab(id: string, focusComposer = true): void {
    if (!this.#layout) return;

    this.#focusTab = id;
    this.#layout = activateTab(this.#layout, id);
    this.#showActiveViews(this.#layout);
    this.refresh();

    if (focusComposer) this.#views.get(id)?.focus();
    else {
      this.#tabElements()
        .find((tabElement) => tabElement.dataset.tab === id)
        ?.focus();
    }
  }

  /** Goes to the tab `step` places further, around the end. */
  cycle(step: 1 | -1): void {
    if (!this.#layout) return;

    const tabs = allTabs(this.#layout);
    const activeIndex = tabs.findIndex((tab) => tab.id === this.#focusTab);
    const target = tabs[(activeIndex + step + tabs.length) % tabs.length];
    if (target) this.showTab(target.id);
  }

  closeFocused(): void {
    if (this.#focusTab) this.#close(this.#focusTab);

    this.focusedView?.focus();
  }

  closeChat(chatId: string, engine: Engine): void {
    if (!this.#layout) return;

    for (const tab of allTabs(this.#layout)) {
      if (showsChat(tab, chatId, engine)) this.#close(tab.id);
    }
  }

  /** The tab moved to the other engine, so its chat is made again there. */
  rebuild(tab: Tab): void {
    this.#drop(tab.id);
    if (this.#layout) this.#commit(this.#layout);

    this.#views.get(tab.id)?.focus();
  }

  /** The default model or the models changed. `route` moves an unused tab to its engine and says whether it did. */
  followDefaults(route: (tab: Tab) => boolean): void {
    const unused = this.#layout ? allTabs(this.#layout).filter((tab) => !tab.chatId && tab.provider === undefined) : [];
    const moved = unused.filter((tab) => route(tab));
    for (const tab of moved) this.#drop(tab.id);

    if (this.#layout && moved.length > 0) this.#commit(this.#layout);
    else for (const view of this.views) view.fillProviders();
  }

  /**
   * A tab's title, state or model changed: repaints the rows without touching the chats. A row that
   * reads the same is left alone.
   */
  refresh(): void {
    if (!this.#layout) return;

    this.#hover.hide();
    for (const group of allGroups(this.#layout)) this.#refreshTabStrip(group);

    this.#options.onChange();
    this.#save();
  }

  #releaseLayout(): void {
    this.#layoutListeners.abort();
    for (const tabStrip of this.#tabStrips.values()) tabStrip.destroy();
    this.#tabStrips.clear();
  }

  destroy(): void {
    this.#hover.hide();
    this.#releaseLayout();
    for (const view of this.views) view.destroy();
    this.#views.clear();
  }

  #focusGroup(layout: LayoutNode): Group {
    return (this.#focusTab ? groupOf(layout, this.#focusTab) : null) ?? (allGroups(layout)[0] as Group);
  }

  #close(id: string): void {
    if (!this.#layout) return;

    const closing = allTabs(this.#layout).find((tab) => tab.id === id);
    if (closing) this.#options.onClosing(closing);

    const remaining = closeTab(this.#layout, id);
    this.#drop(id);
    const layout = remaining ?? newGroup(createTabLayoutId(), createTab(this.#options.preferredEngine()));
    if (this.#focusTab === id) this.#focusTab = this.#focusGroup(layout).active;

    this.#commit(layout);
  }

  #drop(tabId: string): void {
    this.#views.get(tabId)?.destroy();
    this.#views.delete(tabId);
  }

  #commit(layout: LayoutNode): void {
    this.#layout = layout;
    this.#render();
    this.#save();
  }

  #save(): void {
    const text = JSON.stringify(this.#layout);
    if (text === this.#savedLayout) return;

    this.#savedLayout = text;
    this.#options.saveLayout(text);
  }

  #tabElements(): HTMLElement[] {
    return [...this.root.querySelectorAll<HTMLElement>(`.${TAB_STRIP_CLASS.tab}`)];
  }

  #getOrCreateView(tab: Tab): ChatView {
    const existing = this.#views.get(tab.id);
    if (existing) return existing;

    const view = this.#options.createView(tab);
    this.#views.set(tab.id, view);
    return view;
  }

  #showActiveViews(layout: LayoutNode): void {
    for (const group of allGroups(layout)) {
      for (const tab of group.tabs) this.#getOrCreateView(tab).setVisible(tab.id === group.active);
    }
  }

  #render(): void {
    const layout = this.#layout;
    if (!layout) return;

    this.#hover.hide();
    const { views } = this;
    const typingView = views.find((view) => view.focused);
    for (const view of views) view.keepScroll();

    // First, so the tab rows drawn below show what being seen changed.
    this.#showActiveViews(layout);
    this.#releaseLayout();
    this.#layoutListeners = new AbortController();
    setChildren(this.root, [this.#draw(layout, '')]);
    for (const view of views) view.restoreScroll();
    typingView?.focus();
    this.#options.onChange();
  }

  /** `path` leads to the node from the top: an `a` or a `b` for each split on the way. */
  #draw(node: LayoutNode, path: string): HTMLElement {
    const { doc } = this.#options;

    if (node.kind === 'split') {
      return createSplitBox({
        doc,
        signal: this.#layoutListeners.signal,
        split: node,
        first: this.#draw(node.a, `${path}a`),
        second: this.#draw(node.b, `${path}b`),
        onResized: (ratio) => {
          if (!this.#layout) return;

          this.#layout = setRatio(this.#layout, path, ratio);
          this.#save();
        },
        onEvened: (ratio) => {
          if (this.#layout) this.#commit(setRatio(this.#layout, path, ratio));
        },
      });
    }

    const tabStrip = this.#createTabStrip(node);
    this.#tabStrips.set(node.id, tabStrip);
    const body = createElement(doc, 'div', {
      className: SPLIT_CLASS.groupBody,
      children: node.tabs.map((tab) => this.#getOrCreateView(tab).root),
    });
    return createElement(doc, 'div', {
      className: SPLIT_CLASS.group,
      dataset: { group: node.id },
      children: [tabStrip.root, body],
    });
  }

  #refreshTabStrip(group: Group): void {
    const current = this.#tabStrips.get(group.id);
    if (!current) return;

    const tabStrip = this.#createTabStrip(group);

    if (tabStrip.root.isEqualNode(current.root)) {
      tabStrip.destroy();
      return;
    }

    current.destroy();
    current.root.replaceWith(tabStrip.root);
    this.#tabStrips.set(group.id, tabStrip);
  }

  #createTabStrip(group: Group): TabStrip {
    const tabs = group.tabs.map((tab) => {
      const { title, busy: isBusy, attention: needsAttention } = this.#getOrCreateView(tab);
      const presentation = describeTab({
        tab,
        activeTabId: group.active,
        focusedTabId: this.#focusTab,
        title,
        isBusy,
        needsAttention,
      });
      return { tab, presentation };
    });
    return new TabStrip({
      doc: this.#options.doc,
      group,
      tabs,
      onActivate: (tabId, focusComposer) => this.showTab(tabId, focusComposer),
      onClose: (tabId) => this.#close(tabId),
      onCreate: (groupId) => this.newTab({ groupId }),
      onShowTitle: (tabElement, label, title) => this.#hover.show(tabElement, label, title),
      onHideTitle: () => this.#hover.hide(),
      onPress: (event, tab, signal) => this.#press(event, tab, signal),
    });
  }

  #press(event: PointerEvent, tab: Tab, signal: AbortSignal): void {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return;

    this.#hover.hide();
    void new TabDrag(event, {
      panelRoot: this.#options.panelRoot,
      tabId: tab.id,
      title: this.#views.get(tab.id)?.title ?? '',
      signal,
      onClick: () => this.showTab(tab.id),
      onDrop: (drop) => this.#move(tab.id, drop),
    });
  }

  #move(tabId: string, { groupId, zone, index }: Drop): void {
    if (!this.#layout) return;

    this.#focusTab = tabId;
    const target = { targetId: groupId, zone, newGroupId: createTabLayoutId() };
    this.#commit(moveTab(this.#layout, tabId, { ...target, ...(index === undefined ? {} : { index }) }));
  }
}
