import { createElement, DOM_ATTRIBUTE, updateElement } from '../../shared/dom/element.ts';
import { RUN_TEXT, SCROLL_END_TOLERANCE_PX, THINKING_CLASS } from './chat-view-constants.ts';

const LEADING_WHITESPACE = /^\s+/;
/** Two elements per pass: a label row and its text. */
const MAX_THINKING_ELEMENTS = 10;
/** How much of one thinking pass stays on screen. */
const MAX_PASS_CHARS = 4_000;

/**
 * What the model thinks, as plain text: a label per pass, and only the end of a long thought.
 * Keeping only recent passes prevents a long tool loop from expanding the run card forever.
 */
export class RunThinking {
  readonly root: HTMLElement;
  readonly #doc: Document;
  readonly #onNewPass: () => void;
  readonly #body: HTMLElement;
  #passes = 0;
  /** The current pass's text. */
  #pass: HTMLElement | null = null;

  constructor(doc: Document, onNewPass: () => void) {
    this.#doc = doc;
    this.#onNewPass = onNewPass;
    this.#body = createElement(doc, 'div', {
      className: THINKING_CLASS.body,
      attributes: { [DOM_ATTRIBUTE.role]: 'log', [DOM_ATTRIBUTE.ariaLive]: 'off' },
    });
    this.root = createElement(doc, 'section', {
      className: THINKING_CLASS.root,
      hidden: true,
      attributes: { [DOM_ATTRIBUTE.ariaLabel]: RUN_TEXT.thinkingActivity },
      children: [createElement(doc, 'div', { className: THINKING_CLASS.head, text: RUN_TEXT.thinking }), this.#body],
    });
  }

  /** False when there was nothing to show. */
  add(text: string, isLocal: boolean): boolean {
    // Some providers send an empty marker before any actual reasoning. It is useful to their
    // stream protocol, but rendering it made an empty "Thinking / Reasoning" panel that looked
    // like the task had stalled. Once a pass has started, preserve whitespace-only chunks: a
    // streamed space may be the separator between two otherwise separate text chunks.
    if (this.#pass === null && text.trim() === '') return false;

    this.#append(this.#pass ?? this.#startPass(isLocal), text);
    return true;
  }

  /** The next thought starts a pass of its own. */
  endPass(): void {
    this.#pass = null;
  }

  #startPass(isLocal: boolean): HTMLElement {
    this.#passes += 1;
    this.#onNewPass();
    const label = RUN_TEXT.reasoning(this.#passes, isLocal);
    const pass = createElement(this.#doc, 'div', { className: THINKING_CLASS.said, hidden: true });
    this.#body.append(
      createElement(this.#doc, 'div', {
        className: THINKING_CLASS.row,
        children: [
          createElement(this.#doc, 'span', { className: THINKING_CLASS.dot }),
          createElement(this.#doc, 'span', { className: THINKING_CLASS.label, text: label }),
        ],
      }),
      pass,
    );
    while (this.#body.children.length > MAX_THINKING_ELEMENTS) this.#body.firstElementChild?.remove();

    updateElement(this.root, { hidden: false });
    this.#pass = pass;
    return pass;
  }

  #append(pass: HTMLElement, addition: string): void {
    if (addition === '') return;

    const box = this.#body;
    const isAtEnd = box.scrollHeight - box.scrollTop - box.clientHeight < SCROLL_END_TOLERANCE_PX.thinking;
    const text = `${pass.textContent}${addition}`.slice(-MAX_PASS_CHARS).replace(LEADING_WHITESPACE, '');
    updateElement(pass, { text, hidden: text === '' });
    // Follow the newest text, unless you scrolled up to read.
    if (isAtEnd) box.scrollTop = box.scrollHeight;
  }
}
