import type { ChatMeta } from '../../contracts/plugin-contracts.ts';
import { createButton } from '../../shared/dom/buttons.ts';
import { setChildren, updateElement, createElement, DOM_ATTRIBUTE, setAttributes } from '../../shared/dom/element.ts';
import { icon } from '../../shared/icon-library/index.ts';
import type { IconName } from '../../shared/icon-library/index.ts';
import type { EngineChat } from './engines.ts';
import { PANEL_CLASS, PANEL_ICON_SIZE_PX, SIDEBAR_CLASS, SIDEBAR_TEXT } from './panel-shell-constants.ts';

/** From this width the sidebar sits next to the chats instead of over them (see styles/panel-theme.ts). */
const SIDE_STAYS_PX = 640;

export type SidebarOptions = {
  doc: Document;
  signal: AbortSignal;
  panelRoot: HTMLElement;
  /** Whether the engines answer, at the bottom. */
  status: HTMLElement;
  chats: () => readonly EngineChat[];
  /** `isShown`: it is the chat you are in. `needsYou`: a reply is running, or something waits for you. */
  stateOf: (item: EngineChat) => { isShown: boolean; needsYou: boolean };
  onNewChat: () => void;
  onInstructions: () => void;
  onSettings: () => void;
  onOpenChat: (item: EngineChat) => void;
  onDeleteChat: (item: EngineChat) => void;
};

type NavButton = { name: IconName; label: string; title: string; onClick: () => void };

/** Your chats, your instructions and the settings, beside the chats or over them. */
export class Sidebar {
  readonly root: HTMLElement;
  /** Behind the sidebar of a narrow panel: a click there closes it. */
  readonly scrim: HTMLElement;
  readonly #options: SidebarOptions;
  readonly #search: HTMLInputElement;
  readonly #list: HTMLElement;
  readonly #instructions: HTMLButtonElement;

  constructor(options: SidebarOptions) {
    const { doc } = options;
    this.#options = options;
    this.#search = this.#createSearch();
    this.#list = createElement(doc, 'div', { className: SIDEBAR_CLASS.list });
    this.#instructions = this.#navButton({
      name: 'customize',
      label: SIDEBAR_TEXT.instructions,
      title: SIDEBAR_TEXT.instructionsTitle,
      onClick: () => {
        options.onInstructions();
        this.closeIfNarrow();
      },
    });
    this.root = createElement(doc, 'div', {
      className: SIDEBAR_CLASS.root,
      hidden: true,
      children: [
        this.#newChatButton(),
        createElement(doc, 'label', {
          className: SIDEBAR_CLASS.search,
          children: [icon(doc, 'search', PANEL_ICON_SIZE_PX), this.#search],
        }),
        this.#instructions,
        createElement(doc, 'div', { className: SIDEBAR_CLASS.title, text: SIDEBAR_TEXT.chats }),
        this.#list,
        this.#foot(),
      ],
    });
    this.scrim = createElement(doc, 'div', { className: PANEL_CLASS.scrim });
    this.scrim.addEventListener('click', () => this.closeIfNarrow(), { signal: options.signal });
  }

  toggle(): void {
    updateElement(this.root, { hidden: !this.root.hidden });
    if (!this.root.hidden) this.#search.focus();
  }

  /** Beside a wide panel it can stay; over a narrow one it would cover what you just opened. */
  closeIfNarrow(): void {
    if (this.#options.panelRoot.getBoundingClientRect().width < SIDE_STAYS_PX) {
      updateElement(this.root, { hidden: true });
    }
  }

  markInstructions(isOpen: boolean): void {
    this.#instructions.classList.toggle(PANEL_CLASS.active, isOpen);
  }

  /** Draws your chats again, those that match the search. */
  refresh(): void {
    const needle = this.#search.value.trim().toLowerCase();
    const matching = this.#options.chats().filter(({ chat }) => chat.title.toLowerCase().includes(needle));
    setChildren(
      this.#list,
      matching.map((item) => this.#chatLine(item)),
    );
  }

  #createSearch(): HTMLInputElement {
    const search = createElement(this.#options.doc, 'input', {
      className: SIDEBAR_CLASS.searchInput,
      attributes: { [DOM_ATTRIBUTE.ariaLabel]: SIDEBAR_TEXT.searchLabel },
    });
    search.type = 'search';
    search.placeholder = SIDEBAR_TEXT.search;
    search.addEventListener('input', () => this.refresh(), { signal: this.#options.signal });
    return search;
  }

  #navButton({ name, label, title, onClick }: NavButton): HTMLButtonElement {
    const { doc } = this.#options;
    return createButton(doc, {
      className: SIDEBAR_CLASS.row,
      title,
      content: [icon(doc, name, PANEL_ICON_SIZE_PX), createElement(doc, 'span', { text: label })],
      onClick,
      signal: this.#options.signal,
    });
  }

  #newChatButton(): HTMLButtonElement {
    const button = this.#navButton({
      name: 'plus',
      label: SIDEBAR_TEXT.newChat,
      title: SIDEBAR_TEXT.newChatTitle,
      onClick: () => {
        this.#options.onNewChat();
        this.closeIfNarrow();
      },
    });
    button.classList.add(SIDEBAR_CLASS.newChat);
    return button;
  }

  #foot(): HTMLElement {
    const { doc, status, onSettings } = this.#options;
    const settings = createButton(doc, {
      className: PANEL_CLASS.iconButton,
      title: SIDEBAR_TEXT.settings,
      icon: icon(doc, 'settings', PANEL_ICON_SIZE_PX),
      onClick: onSettings,
      signal: this.#options.signal,
    });
    return createElement(doc, 'div', { className: SIDEBAR_CLASS.footer, children: [status, settings] });
  }

  #chatLine(item: EngineChat): HTMLElement {
    const { doc, onOpenChat, stateOf } = this.#options;
    const { isShown, needsYou } = stateOf(item);
    const label = item.chat.title;
    const row = this.#navButton({
      name: 'chat',
      label,
      title: label,
      onClick: () => {
        onOpenChat(item);
        this.closeIfNarrow();
      },
    });
    setAttributes(row, { [DOM_ATTRIBUTE.ariaLabel]: label });
    row.classList.add(SIDEBAR_CLASS.chatRow);
    row.classList.toggle(PANEL_CLASS.active, isShown);
    if (needsYou) row.append(createElement(doc, 'span', { className: SIDEBAR_CLASS.dot }));

    const bin = createButton(doc, {
      className: SIDEBAR_CLASS.deleteButton,
      title: SIDEBAR_TEXT.deleteChat,
      icon: icon(doc, 'trash', PANEL_ICON_SIZE_PX),
      onClick: () => this.#askDelete(item, line),
      signal: this.#options.signal,
    });
    const line = createElement(doc, 'div', { className: SIDEBAR_CLASS.chatLine, children: [row, bin] });
    return line;
  }

  /** It can't be undone, so the bin asks once, in place. */
  #askDelete(item: EngineChat, line: HTMLElement): void {
    const { doc, onDeleteChat } = this.#options;
    const keep = createButton(doc, {
      className: SIDEBAR_CLASS.keep,
      label: SIDEBAR_TEXT.keep,
      title: SIDEBAR_TEXT.keepTitle,
      onClick: () => this.refresh(),
      signal: this.#options.signal,
    });
    const confirm = createButton(doc, {
      className: SIDEBAR_CLASS.confirmDelete,
      label: SIDEBAR_TEXT.confirmDelete,
      title: SIDEBAR_TEXT.confirmDeleteTitle,
      onClick: () => onDeleteChat(item),
      signal: this.#options.signal,
    });
    line.classList.add(SIDEBAR_CLASS.asking);
    setChildren(line, [this.#deleteQuestion(item.chat), keep, confirm]);
    keep.focus();
  }

  #deleteQuestion({ saved }: ChatMeta): HTMLElement {
    const question = saved ? SIDEBAR_TEXT.deleteSavedQuestion(saved.page) : SIDEBAR_TEXT.deleteQuestion;
    return createElement(this.#options.doc, 'span', { className: SIDEBAR_CLASS.question, text: question });
  }
}
