import { contextRing, paintContextRing } from '../../shared/context-ring/index.ts';
import type { ContextUse } from '../../shared/context-ring/index.ts';
import { createButton } from '../../shared/dom/buttons.ts';
import { setChildren, createElement, DOM_ATTRIBUTE, setAttributes, updateElement } from '../../shared/dom/element.ts';
import { compactTokenLabel, contextPercent, fullNumber } from '../turn-inspector/trace-labels.ts';
import { CHAT_ICON_SIZE_PX, RUN_CONTEXT_CLASS, RUN_CONTEXT_TEXT } from './chat-view-constants.ts';

type OpenPopover = { root: HTMLElement; listeners: AbortController };

/** Keeps the useful context number in the run's header; full counts live in a small popover. */
export class RunContext {
  readonly button: HTMLButtonElement;
  readonly #doc: Document;
  readonly #onOpen: () => void;
  readonly #label: HTMLElement;
  /** Fills as the window fills, and reddens near the end. */
  readonly #ring: SVGSVGElement;
  #context: ContextUse | null = null;
  #popover: OpenPopover | null = null;

  /** `onOpen` runs before the popover opens, so the chat can close another one. */
  constructor(doc: Document, onOpen: () => void) {
    this.#doc = doc;
    this.#onOpen = onOpen;
    this.#ring = contextRing(doc, null, CHAT_ICON_SIZE_PX.contextRing);
    this.#label = createElement(doc, 'span', { className: RUN_CONTEXT_CLASS.label });
    this.button = createButton(doc, {
      className: RUN_CONTEXT_CLASS.button,
      title: RUN_CONTEXT_TEXT.buttonTitle,
      content: [this.#ring, this.#label],
      onClick: () => this.#toggle(),
    });
    updateElement(this.button, { hidden: true });
    setAttributes(this.button, { [DOM_ATTRIBUTE.ariaHasPopup]: 'dialog', [DOM_ATTRIBUTE.ariaExpanded]: 'false' });
  }

  show(context: ContextUse): void {
    this.#context = context;
    paintContextRing(this.#ring, context);
    updateElement(this.#label, { text: RUN_CONTEXT_TEXT.label(compactTokenLabel(context.used)) });
    const summary = RUN_CONTEXT_TEXT.summary(
      fullNumber(context.used),
      fullNumber(context.window),
      contextPercent(context),
    );
    updateElement(this.button, { title: summary, hidden: false });
    setAttributes(this.button, { [DOM_ATTRIBUTE.ariaLabel]: summary });
    if (this.#popover) setChildren(this.#popover.root, this.#details(context));
  }

  close(): void {
    this.#popover?.listeners.abort();
    this.#popover?.root.remove();
    this.#popover = null;
    setAttributes(this.button, { [DOM_ATTRIBUTE.ariaExpanded]: 'false' });
  }

  #toggle(): void {
    if (this.#popover) this.close();
    else if (this.#context) this.#open(this.#context);
  }

  #open(context: ContextUse): void {
    this.#onOpen();
    const listeners = new AbortController();
    const root = createElement(this.#doc, 'section', {
      className: RUN_CONTEXT_CLASS.popover,
      attributes: { [DOM_ATTRIBUTE.role]: 'dialog', [DOM_ATTRIBUTE.ariaLabel]: RUN_CONTEXT_TEXT.popover },
      children: this.#details(context),
    });
    this.#popover = { root, listeners };
    this.button.after(root);
    setAttributes(this.button, { [DOM_ATTRIBUTE.ariaExpanded]: 'true' });
    const options = { capture: true, signal: listeners.signal };
    this.#doc.addEventListener(
      'pointerdown',
      (event) => {
        const target = event.target as Node | null;
        if (!target || (!root.contains(target) && !this.button.contains(target))) this.close();
      },
      options,
    );
    this.#doc.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape') return;

        event.preventDefault();
        this.close();
        this.button.focus();
      },
      options,
    );
  }

  #details(context: ContextUse): HTMLElement[] {
    const percent = contextPercent(context);
    const fill = createElement(this.#doc, 'span', { className: RUN_CONTEXT_CLASS.fill });
    fill.style.width = `${percent}%`;
    return [
      createElement(this.#doc, 'strong', { className: RUN_CONTEXT_CLASS.title, text: RUN_CONTEXT_TEXT.heading }),
      createElement(this.#doc, 'span', {
        className: RUN_CONTEXT_CLASS.value,
        text: RUN_CONTEXT_TEXT.value(fullNumber(context.used), fullNumber(context.window)),
      }),
      createElement(this.#doc, 'span', {
        className: RUN_CONTEXT_CLASS.meter,
        attributes: {
          [DOM_ATTRIBUTE.role]: 'meter',
          [DOM_ATTRIBUTE.ariaLabel]: RUN_CONTEXT_TEXT.meter,
          [DOM_ATTRIBUTE.ariaValueMin]: '0',
          [DOM_ATTRIBUTE.ariaValueMax]: String(context.window),
          [DOM_ATTRIBUTE.ariaValueNow]: String(context.used),
        },
        children: [fill],
      }),
      createElement(this.#doc, 'span', {
        className: RUN_CONTEXT_CLASS.detail,
        text: RUN_CONTEXT_TEXT.detail(percent),
      }),
    ];
  }
}
