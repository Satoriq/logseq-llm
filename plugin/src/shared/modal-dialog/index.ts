import { createButton } from '../dom/buttons.ts';
import { Component } from '../dom/component.ts';
import { createElement, DOM_ATTRIBUTE } from '../dom/element.ts';
import {
  MODAL_DIALOG_CLASS,
  MODAL_DIALOG_KEY,
  MODAL_DIALOG_ROLE,
  MODAL_DIALOG_TEXT,
  modalClassName,
} from './modal-dialog-constants.ts';

export type ModalDialogOptions = {
  document: Document;
  host: HTMLElement;
  /** The dialog's accessible name. */
  label: string;
  /** The visible heading beside the close button. */
  title: string;
  /** The close button's tooltip. */
  closeTitle: string;
  wrapperClassName?: string;
  dialogClassName?: string;
  bodyClassName?: string;
  /** Opening a dialog closes the one already open with the same key in the same host. */
  instanceKey?: string;
  opener?: HTMLElement | null;
  /** Runs before the shell is removed, so a consumer can close nested transient UI first. */
  onClose?: () => void;
};

type ModalElements = {
  root: HTMLDivElement;
  dialog: HTMLDivElement;
  header: HTMLDivElement;
  body: HTMLDivElement;
  actions: HTMLDivElement;
};

const openDialogsByHost = new WeakMap<HTMLElement, Map<string, ModalDialog>>();

function createModalElements(options: ModalDialogOptions): ModalElements {
  const doc = options.document;
  const header = createElement(doc, 'div', {
    className: MODAL_DIALOG_CLASS.header,
    children: [createElement(doc, 'strong', { text: options.title })],
  });
  const body = createElement(doc, 'div', { className: modalClassName(MODAL_DIALOG_CLASS.body, options.bodyClassName) });
  const actions = createElement(doc, 'div', { className: MODAL_DIALOG_CLASS.actions });
  const dialog = createElement(doc, 'div', {
    className: modalClassName(MODAL_DIALOG_CLASS.dialog, options.dialogClassName),
    tabIndex: -1,
    attributes: {
      [DOM_ATTRIBUTE.role]: MODAL_DIALOG_ROLE.dialog,
      [DOM_ATTRIBUTE.ariaModal]: 'true',
      [DOM_ATTRIBUTE.ariaLabel]: options.label,
    },
    children: [header, body, actions],
  });
  const root = createElement(doc, 'div', {
    className: modalClassName(MODAL_DIALOG_CLASS.wrapper, options.wrapperClassName),
    children: [dialog],
  });
  return { root, dialog, header, body, actions };
}

/**
 * A short-lived accessible modal: heading, close button, body and action row, with backdrop and Escape
 * dismissal, focus return, and listener cleanup. Consumers fill `body` and `actions`.
 */
export class ModalDialog extends Component {
  readonly dialog: HTMLDivElement;
  readonly body: HTMLDivElement;
  readonly actions: HTMLDivElement;
  readonly #host: HTMLElement;
  readonly #document: Document;
  readonly #opener: HTMLElement | null;
  readonly #instanceKey: string | undefined;
  readonly #onClose: (() => void) | undefined;
  #closed = false;

  constructor(options: ModalDialogOptions) {
    const elements = createModalElements(options);
    super(elements.root);
    this.dialog = elements.dialog;
    this.body = elements.body;
    this.actions = elements.actions;
    this.#host = options.host;
    this.#document = options.document;
    this.#opener =
      options.opener === undefined ? (options.document.activeElement as HTMLElement | null) : options.opener;
    this.#instanceKey = options.instanceKey;
    this.#onClose = options.onClose;
    elements.header.append(this.#createCloseButton(options));
    this.root.addEventListener('pointerdown', (event) => this.#handleBackdropPointer(event), { signal: this.signal });
    this.root.addEventListener('keydown', (event) => this.#handleKeydown(event), { signal: this.signal });
    // The panel stops key events from reaching Logseq, so this sees only keys aimed at <body>: where focus
    // lands when a redraw removes the focused button. Escape must still close the dialog then.
    this.#document.addEventListener('keydown', (event) => this.#handleKeydownWithoutFocus(event), {
      signal: this.signal,
    });
  }

  get lifecycleSignal(): AbortSignal {
    return this.signal;
  }

  /** True once the dialog was dismissed, so late asynchronous results know not to redraw it. */
  get isClosed(): boolean {
    return this.#closed;
  }

  open(): void {
    this.#replaceOpenInstance();
    this.#host.appendChild(this.root);
    this.dialog.focus();
  }

  close(): void {
    if (this.#closed) return;

    this.#closed = true;
    this.#forgetOpenInstance();
    this.#onClose?.();
    this.destroy();
    this.root.remove();
    this.#opener?.focus();
  }

  #createCloseButton(options: ModalDialogOptions): HTMLButtonElement {
    return createButton(options.document, {
      className: MODAL_DIALOG_CLASS.closeButton,
      label: MODAL_DIALOG_TEXT.closeGlyph,
      title: options.closeTitle,
      signal: this.signal,
      onClick: () => this.close(),
    });
  }

  #replaceOpenInstance(): void {
    if (this.#instanceKey === undefined) return;

    const openDialogs = openDialogsByHost.get(this.#host) ?? new Map<string, ModalDialog>();
    openDialogs.get(this.#instanceKey)?.close();
    openDialogs.set(this.#instanceKey, this);
    openDialogsByHost.set(this.#host, openDialogs);
  }

  #forgetOpenInstance(): void {
    if (this.#instanceKey === undefined) return;

    const openDialogs = openDialogsByHost.get(this.#host);
    if (openDialogs?.get(this.#instanceKey) === this) openDialogs.delete(this.#instanceKey);
  }

  #handleBackdropPointer(event: PointerEvent): void {
    if (event.target === this.root) this.close();
  }

  #handleKeydown(event: KeyboardEvent): void {
    if (event.key !== MODAL_DIALOG_KEY.close || event.defaultPrevented) return;

    event.preventDefault();
    this.close();
  }

  #handleKeydownWithoutFocus(event: KeyboardEvent): void {
    const target = event.target;
    if (target === this.#document.body || target === this.#document.documentElement) this.#handleKeydown(event);
  }
}
