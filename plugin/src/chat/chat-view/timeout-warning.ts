import { createButton } from '../../shared/dom/buttons.ts';
import { updateElement, createElement, DOM_ATTRIBUTE } from '../../shared/dom/element.ts';
import type { ApiTimeoutWarning } from '../../contracts/plugin-contracts.ts';
import { formatTimeoutDuration } from '../chat-view-utils.ts';
import { TIMEOUT_WARNING_CLASS, TIMEOUT_WARNING_TEXT } from './chat-view-constants.ts';

/** Used when the timeout warning carries no usable duration. */
const FALLBACK_WARNING_MINUTES = 30;

/** Lifts the turn's time limit. False when that turn had already ended. */
export type ContinueWithoutTimeout = () => Promise<boolean>;

/** The API safety-deadline prompt of a reply that has entered its final warning period. */
export class TimeoutWarning {
  readonly root: HTMLElement;
  readonly #text: HTMLElement;
  readonly #button: HTMLButtonElement;

  constructor(doc: Document, warning: ApiTimeoutWarning, continueTurn: ContinueWithoutTimeout) {
    const elapsed = formatTimeoutDuration(warning.elapsedMs, FALLBACK_WARNING_MINUTES);
    const remaining = formatTimeoutDuration(warning.remainingMs, FALLBACK_WARNING_MINUTES);
    this.#text = createElement(doc, 'div', {
      className: TIMEOUT_WARNING_CLASS.text,
      text: TIMEOUT_WARNING_TEXT.warning(elapsed, remaining),
    });
    this.#button = createButton(doc, {
      className: TIMEOUT_WARNING_CLASS.continueButton,
      label: TIMEOUT_WARNING_TEXT.continue,
      title: TIMEOUT_WARNING_TEXT.continueTitle,
      onClick: () => void this.#continue(continueTurn),
    });
    this.root = createElement(doc, 'div', {
      className: TIMEOUT_WARNING_CLASS.root,
      attributes: { [DOM_ATTRIBUTE.role]: 'status' },
      children: [this.#text, this.#button],
    });
  }

  showContinued(): void {
    updateElement(this.#text, { text: TIMEOUT_WARNING_TEXT.continued });
    this.#button.remove();
  }

  async #continue(continueTurn: ContinueWithoutTimeout): Promise<void> {
    this.#button.disabled = true;
    updateElement(this.#button, { text: TIMEOUT_WARNING_TEXT.continuing });

    try {
      if (!(await continueTurn())) updateElement(this.#button, { text: TIMEOUT_WARNING_TEXT.alreadyEnded });
    } catch {
      this.#button.disabled = false;
      updateElement(this.#button, { text: TIMEOUT_WARNING_TEXT.retry });
    }
  }
}
