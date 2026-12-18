import { Component } from '../dom/component.ts';
import { anchoredOverlayMaximumHeight, anchoredOverlayPosition } from '../dom/anchored-overlay.ts';
import { updateElement, createElement, DOM_ATTRIBUTE, isNode, setAttributes } from '../dom/element.ts';
import { PANEL_ROOT_SELECTOR } from '../dom/panel-root-constants.ts';
import { rovingTargetIndex } from '../dom/keyboard.ts';
import { icon } from '../icon-library/index.ts';
import { shortLabel } from '../../settings/plugin-settings-schema/index.ts';
import type { Effort, ModelInfo, ProviderInfo } from '../../contracts/plugin-contracts';
import {
  POPUP_MENU_ATTRIBUTE,
  POPUP_MENU_CLASS,
  POPUP_MENU_KEY,
  POPUP_MENU_LAYOUT,
  POPUP_MENU_ROLE,
  POPUP_MENU_SELECTOR,
  POPUP_MENU_TEXT,
} from './popup-menu-constants.ts';
import type { MenuRow, ModelChoice, Picker } from './types';

const MODEL_REFRESH_MS = 30_000;
const CLI_PROVIDER_ID = /^(?:claude|codex)$/iu;

export type { MenuRow, ModelChoice, Picker } from './types';

/**
 * The panel's lists. A <select> opens the system's own menu, which can't look like the panel. A
 * menu sits on the panel itself rather than next to its button, because a split pane would
 * cover it. Built with createElement/textContent only (see markdown-renderer.ts for the rules).
 */

const CHEVRON_SIZE_PX = 14;

export const EFFORT_LABEL: Record<Effort, string> = {
  auto: 'Auto',
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
};

/** The source is a group label only; model choices stay in one picker. */
function modelSourceLabel(provider: ProviderInfo): string {
  if (provider.id === 'native-huggingface') return POPUP_MENU_TEXT.browserLocalSource;
  if (provider.id === 'ollama') return POPUP_MENU_TEXT.ollamaSource;
  if (CLI_PROVIDER_ID.test(provider.id)) return POPUP_MENU_TEXT.cliSource(shortLabel(provider));

  return POPUP_MENU_TEXT.bridgeSource(shortLabel(provider));
}

export type ModelRowOptions = {
  current: ModelChoice | null;
  choose: (choice: ModelChoice) => void;
  installLocal?: () => void;
};

function installLocalRow(installLocal: () => void): MenuRow {
  return {
    kind: 'item',
    label: POPUP_MENU_TEXT.installLocal,
    value: 'install-local',
    name: 'settings',
    title: POPUP_MENU_TEXT.installLocalTitle,
    pick: installLocal,
  };
}

function menuModels(provider: ProviderInfo): ModelInfo[] {
  const id = provider.id.toLowerCase();
  if (!CLI_PROVIDER_ID.test(id)) return provider.models;

  // CLI aliases can expose the version only in their display name.
  const hidden =
    id === 'codex'
      ? /^(?:openai[/:])?(?:gpt|codex)[ -]?5(?!\d)/iu
      : /^(?:claude[ -])?(?:(?:opus|sonnet|haiku|fable)[ -])?4(?!\d)/iu;

  return provider.models.filter((model) => !hidden.test(model.id) && !hidden.test(model.label));
}

export function modelRows(providers: ProviderInfo[], options: ModelRowOptions): MenuRow[] {
  const { current, choose, installLocal } = options;

  return providers.flatMap((provider): MenuRow[] => {
    const models = menuModels(provider);
    if (!models.length && CLI_PROVIDER_ID.test(provider.id)) return [];

    return [
      { kind: 'group', label: modelSourceLabel(provider) },
      ...(provider.id === 'native-huggingface' && provider.models.length === 0 && installLocal
        ? [installLocalRow(installLocal)]
        : []),
      ...models.map((model): MenuRow => ({
        kind: 'item',
        label: model.label,
        value: `${provider.id}/${model.id}`,
        on: current?.provider === provider.id && current.model === model.id,
        pick: () => choose({ provider: provider.id, model: model.id }),
      })),
    ];
  });
}

export function effortRows(model: ModelInfo | undefined, current: Effort, choose: (effort: Effort) => void): MenuRow[] {
  return [
    { kind: 'group', label: POPUP_MENU_TEXT.effort },
    ...(model?.efforts ?? ['auto' as const]).map((effort): MenuRow => ({
      kind: 'item',
      label: EFFORT_LABEL[effort],
      value: effort,
      on: effort === current,
      pick: () => choose(effort),
    })),
  ];
}

/** Only one is open at a time. */
let closeOpen: (() => void) | null = null;

export function closeMenu(): void {
  closeOpen?.();
}

type PopupMenuOptions = {
  anchor: HTMLElement;
  host: HTMLElement;
  rows: readonly MenuRow[];
  onClosed: () => void;
};

function createPopupMenuRoot(document: Document): HTMLDivElement {
  return createElement(document, 'div', {
    className: POPUP_MENU_CLASS.root,
    attributes: { [DOM_ATTRIBUTE.role]: POPUP_MENU_ROLE.menu },
  });
}

/** A short-lived anchored menu. Its DOM listeners are released as soon as it closes. */
class PopupMenu extends Component {
  #refreshTimer?: ReturnType<typeof setTimeout>;
  readonly #anchor: HTMLElement;
  readonly #host: HTMLElement;
  readonly #document: Document;
  readonly #onClosed: () => void;

  constructor(options: PopupMenuOptions) {
    super(createPopupMenuRoot(options.anchor.ownerDocument));
    this.#anchor = options.anchor;
    this.#host = options.host;
    this.#document = options.anchor.ownerDocument;
    this.#onClosed = options.onClosed;
    this.root.append(...options.rows.map((row) => this.#createRow(row)));
    this.root.addEventListener('keydown', (event) => this.#handleKeydown(event), { signal: this.signal });
  }

  mount(): void {
    this.#host.appendChild(this.root);
    this.#anchor.classList.add(POPUP_MENU_CLASS.anchorOpen);
    this.#position();
    this.#listenOutsideOnNextTurn();
    this.#focusFirstItem();
  }

  /** Render cached rows immediately. Keep the focused model when new choices arrive. */
  async refreshWhileOpen(refresh: () => Promise<boolean>, rows: () => MenuRow[]): Promise<void> {
    const changed = await refresh();
    if (this.signal.aborted || !this.#anchor.isConnected) return;

    if (changed) {
      const focused = this.#enabledItems().find((item) => item === this.#document.activeElement)?.dataset.value;
      const scroll = this.root.scrollTop;
      this.root.replaceChildren(...rows().map((row) => this.#createRow(row)));
      this.#position();
      this.root.scrollTop = scroll;

      if (focused) {
        const items = this.#enabledItems();
        (items.find((item) => item.dataset.value === focused) ?? items[0])?.focus({ preventScroll: true });
      }
    }

    this.#refreshTimer = setTimeout(() => void this.refreshWhileOpen(refresh, rows), MODEL_REFRESH_MS);
  }

  override destroy(): void {
    clearTimeout(this.#refreshTimer);
    super.destroy();
    this.root.remove();
    this.#anchor.classList.remove(POPUP_MENU_CLASS.anchorOpen);
  }

  close(): void {
    this.destroy();
    this.#onClosed();
  }

  #createRow(row: MenuRow): HTMLElement {
    if (row.kind === 'group') {
      return createElement(this.#document, 'div', {
        className: POPUP_MENU_CLASS.group,
        text: row.label,
      });
    }

    return this.#createItem(row);
  }

  #createItem(row: Extract<MenuRow, { kind: 'item' }>): HTMLButtonElement {
    const label = createElement(this.#document, 'span', { className: POPUP_MENU_CLASS.label, text: row.label });
    const switchIndicator = row.toggle
      ? createElement(this.#document, 'span', { className: POPUP_MENU_CLASS.switch })
      : null;
    const checkMark =
      !row.toggle && row.on
        ? createElement(this.#document, 'span', { className: POPUP_MENU_CLASS.check, text: POPUP_MENU_TEXT.check })
        : null;
    const button = createElement(this.#document, 'button', {
      className: POPUP_MENU_CLASS.item,
      title: row.title === '' ? undefined : row.title,
      dataset: row.value === undefined ? undefined : { value: row.value },
      attributes: {
        [DOM_ATTRIBUTE.type]: 'button',
        [DOM_ATTRIBUTE.role]: row.toggle ? POPUP_MENU_ROLE.checkbox : POPUP_MENU_ROLE.item,
        [POPUP_MENU_ATTRIBUTE.item]: true,
      },
      children: [row.name ? icon(this.#document, row.name) : null, label, switchIndicator, checkMark],
    });
    button.disabled = row.disabled === true;
    if (switchIndicator) this.#bindToggle(button, switchIndicator, row);
    else this.#bindPick(button, row);

    return button;
  }

  #bindToggle(button: HTMLButtonElement, indicator: HTMLSpanElement, row: Extract<MenuRow, { kind: 'item' }>): void {
    let isOn = row.on === true;

    const show = (): void => {
      indicator.classList.toggle(POPUP_MENU_CLASS.switchOn, isOn);
      setAttributes(button, { [DOM_ATTRIBUTE.ariaChecked]: String(isOn) });
    };

    show();
    button.addEventListener(
      'click',
      () => {
        isOn = !isOn;
        show();
        row.pick();
      },
      { signal: this.signal },
    );
  }

  #bindPick(button: HTMLButtonElement, row: Extract<MenuRow, { kind: 'item' }>): void {
    button.addEventListener(
      'click',
      () => {
        this.close();
        row.pick();
      },
      { signal: this.signal },
    );
  }

  #handleKeydown(event: KeyboardEvent): void {
    if (event.key === POPUP_MENU_KEY.forward || event.key === POPUP_MENU_KEY.backward) {
      const items = this.#enabledItems();
      const activeIndex = items.findIndex((item) => item === this.#document.activeElement);
      const targetIndex = rovingTargetIndex(event.key, {
        currentIndex: activeIndex,
        count: items.length,
        axis: 'vertical',
      });
      event.preventDefault();
      if (targetIndex !== null) items[targetIndex]?.focus();

      return;
    }

    if (event.key === POPUP_MENU_KEY.close) {
      // Only the menu: a settings window under it stays open.
      event.preventDefault();
      event.stopPropagation();
      this.close();
      this.#anchor.focus();
    } else if (event.key === POPUP_MENU_KEY.leave) {
      this.close();
    }
  }

  #enabledItems(): HTMLButtonElement[] {
    return [...this.root.querySelectorAll<HTMLButtonElement>(POPUP_MENU_SELECTOR.enabledItem)];
  }

  #listenOutsideOnNextTurn(): void {
    // The press that opened the menu must not count as outside it.
    setTimeout(() => {
      if (!this.signal.aborted) {
        this.#document.addEventListener('pointerdown', (event) => this.#handleOutsidePointer(event), {
          capture: true,
          signal: this.signal,
        });
      }
    }, POPUP_MENU_LAYOUT.outsideListenerDelayMs);
  }

  #handleOutsidePointer(event: PointerEvent): void {
    const target = event.target;
    if (!isNode(target)) return;
    if (!this.root.contains(target) && !this.#anchor.contains(target)) this.close();
  }

  #position(): void {
    const hostBounds = this.#host.getBoundingClientRect();
    const anchorBounds = this.#anchor.getBoundingClientRect();
    this.root.style.maxHeight = `${anchoredOverlayMaximumHeight({ hostBounds, anchorBounds })}px`;
    // Not getBoundingClientRect: the opening animation would measure mid-way through it.
    const { top, left } = anchoredOverlayPosition({
      hostBounds,
      anchorBounds,
      overlaySize: { width: this.root.offsetWidth, height: this.root.offsetHeight },
    });
    this.root.style.top = `${top}px`;
    this.root.style.left = `${left}px`;
  }

  #focusFirstItem(): void {
    this.#enabledItems()[0]?.focus({ preventScroll: true });
  }
}

export function openMenu(anchor: HTMLElement, rows: MenuRow[], live?: Pick<PickerOptions, 'refresh' | 'rows'>): void {
  const wasOpen = anchor.classList.contains(POPUP_MENU_CLASS.anchorOpen);
  closeOpen?.();
  // A second click on the button closes it.
  if (wasOpen) return;

  const host = anchor.closest<HTMLElement>(PANEL_ROOT_SELECTOR);
  if (!host) return;

  const menu = new PopupMenu({ anchor, host, rows, onClosed: () => (closeOpen = null) });
  const close = (): void => menu.close();
  menu.mount();
  closeOpen = close;
  if (live?.refresh) void menu.refreshWhileOpen(live.refresh, live.rows);
}

export type PickerOptions = {
  className: string;
  title: string;
  rows: () => MenuRow[];
  refresh?: () => Promise<boolean>;
  /** Stays in front of the label. */
  prefix?: string;
};

/** A button that shows what's picked and opens a list of the rest. */
export function picker(doc: Document, { className, title, rows, refresh, prefix = '' }: PickerOptions): Picker {
  const text = createElement(doc, 'span');
  const key = prefix ? createElement(doc, 'span', { className: POPUP_MENU_CLASS.pickerKey, text: prefix }) : null;
  const root = createElement(doc, 'button', {
    className,
    title,
    attributes: {
      [DOM_ATTRIBUTE.type]: 'button',
      [DOM_ATTRIBUTE.ariaHasPopup]: POPUP_MENU_ROLE.menu,
    },
    children: [key, text, icon(doc, 'chevron', CHEVRON_SIZE_PX)],
  });
  root.addEventListener('click', (event) => {
    event.preventDefault();
    openMenu(root, rows(), { refresh, rows });
  });
  return {
    root,
    set: (label, value) => {
      updateElement(text, { text: label });
      root.dataset.value = value;
    },
  };
}
