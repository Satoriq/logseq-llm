import { icon } from '../../shared/icon-library/index.ts';
import { createButton } from '../../shared/dom/buttons.ts';
import { classNames } from '../../shared/dom/class-names.ts';
import { Component } from '../../shared/dom/component.ts';
import { createElement, DOM_ATTRIBUTE } from '../../shared/dom/element.ts';
import { listen } from '../../shared/dom/events.ts';
import { isActivationKey, rovingTargetIndex } from '../../shared/dom/keyboard.ts';
import type { Group, Tab } from '../../workspace/tab-layout/index.ts';
import {
  TAB_STRIP_CLASS,
  TAB_STRIP_ICON_SIZE,
  TAB_STRIP_TEXT,
  tabElementId,
  tabPanelId,
} from './tab-strip-constants.ts';
import type { TabPresentation } from './presentation.ts';

export { linkTabPanel } from './aria.ts';
export { describeTab } from './presentation.ts';
export { TAB_STRIP_CLASS, TAB_STRIP_TEXT } from './tab-strip-constants.ts';

export type TabStripItem = { tab: Tab; presentation: TabPresentation };

type TabBinding = {
  options: TabStripOptions;
  tabElement: HTMLElement;
  label: HTMLElement;
  item: TabStripItem;
  index: number;
};

type TabKeydown = { event: KeyboardEvent; options: TabStripOptions; tab: Tab; index: number };

export type TabStripOptions = {
  doc: Document;
  group: Group;
  tabs: readonly TabStripItem[];
  onActivate: (tabId: string, focusComposer: boolean) => void;
  onClose: (tabId: string) => void;
  onCreate: (groupId: string) => void;
  onShowTitle: (tab: HTMLElement, label: HTMLElement, title: string) => void;
  onHideTitle: () => void;
  onPress: (event: PointerEvent, tab: Tab, signal: AbortSignal) => void;
};

/** The focused tab row for one workspace group. Its listeners die with the row on rebuild. */
export class TabStrip extends Component {
  constructor(options: TabStripOptions) {
    super(
      createElement(options.doc, 'div', {
        className: TAB_STRIP_CLASS.tabList,
        attributes: { [DOM_ATTRIBUTE.role]: 'tablist' },
      }),
    );
    this.root.append(
      ...options.tabs.map((item, index) => this.#createTab(options, item, index)),
      this.#newTabButton(options),
    );
  }

  #createTab(options: TabStripOptions, item: TabStripItem, index: number): HTMLElement {
    const { tab, presentation } = item;
    const label = createElement(options.doc, 'span', { className: TAB_STRIP_CLASS.label, text: presentation.title });
    const tabElement = createElement(options.doc, 'div', {
      id: tabElementId(tab.id),
      className: classNames(TAB_STRIP_CLASS.tab, {
        [TAB_STRIP_CLASS.active]: presentation.isActive,
        [TAB_STRIP_CLASS.focused]: presentation.isFocused,
        [TAB_STRIP_CLASS.busy]: presentation.isBusy,
        [TAB_STRIP_CLASS.needsAttention]: presentation.needsAttention,
      }),
      tabIndex: presentation.isActive ? 0 : -1,
      dataset: { tab: tab.id },
      attributes: {
        [DOM_ATTRIBUTE.role]: 'tab',
        [DOM_ATTRIBUTE.ariaLabel]: presentation.accessibleTitle,
        [DOM_ATTRIBUTE.ariaSelected]: String(presentation.isActive),
        [DOM_ATTRIBUTE.ariaControls]: tabPanelId(tab.id),
      },
      children: [label],
    });
    this.#bindTabEvents({ options, tabElement, label, item, index });
    return createElement(options.doc, 'div', {
      className: TAB_STRIP_CLASS.tabItem,
      children: [tabElement, this.#closeButton(options, tab.id)],
    });
  }

  #closeButton(options: TabStripOptions, tabId: string): HTMLButtonElement {
    return createButton(options.doc, {
      className: TAB_STRIP_CLASS.closeButton,
      icon: icon(options.doc, 'close', TAB_STRIP_ICON_SIZE.close),
      title: TAB_STRIP_TEXT.closeTab,
      onClick: () => options.onClose(tabId),
      signal: this.signal,
    });
  }

  #bindTabEvents(binding: TabBinding): void {
    const { options, tabElement, label, item, index } = binding;
    const { tab, presentation } = item;
    const showTitle = (): void => options.onShowTitle(tabElement, label, presentation.accessibleTitle);
    listen({ target: tabElement, type: 'pointerenter', listener: showTitle, signal: this.signal });
    listen({ target: tabElement, type: 'pointerleave', listener: options.onHideTitle, signal: this.signal });
    listen({ target: tabElement, type: 'focusin', listener: showTitle, signal: this.signal });
    listen({
      target: tabElement,
      type: 'focusout',
      listener: (event) => {
        if (!tabElement.contains((event as FocusEvent).relatedTarget as Node | null)) options.onHideTitle();
      },
      signal: this.signal,
    });
    tabElement.addEventListener('pointerdown', (event) => options.onPress(event, tab, this.signal), {
      signal: this.signal,
    });
    tabElement.addEventListener('keydown', (event) => this.#handleKeydown({ event, options, tab, index }), {
      signal: this.signal,
    });
  }

  #handleKeydown(input: TabKeydown): void {
    const { event, options, tab, index } = input;
    if (event.target !== event.currentTarget) return;

    if (isActivationKey(event)) {
      event.preventDefault();
      options.onActivate(tab.id, false);
      return;
    }

    const targetIndex = rovingTargetIndex(event.key, { currentIndex: index, count: options.tabs.length });
    const target = targetIndex === null ? undefined : options.tabs[targetIndex];
    if (!target) return;

    event.preventDefault();
    options.onActivate(target.tab.id, false);
  }

  #newTabButton(options: TabStripOptions): HTMLButtonElement {
    return createButton(options.doc, {
      className: TAB_STRIP_CLASS.newTabButton,
      icon: icon(options.doc, 'plus', TAB_STRIP_ICON_SIZE.newTab),
      title: TAB_STRIP_TEXT.newTab,
      onClick: () => options.onCreate(options.group.id),
      signal: this.signal,
    });
  }
}
