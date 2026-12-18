import { createButton } from '../../shared/dom/buttons.ts';
import { Component } from '../../shared/dom/component.ts';
import { setChildren, updateElement, createElement, DOM_ATTRIBUTE } from '../../shared/dom/element.ts';
import { icon } from '../../shared/icon-library/index';
import type { PendingApproval } from '../approval-cards/types.ts';
import { REVIEW_TRAY_CLASS, REVIEW_TRAY_ICON_SIZE, REVIEW_TRAY_TEXT } from './review-tray-constants.ts';
import { dockHeading, isRiskyReview, reviewStateLabel, waitingReviews } from './review-tray-view.ts';

const CLASS = REVIEW_TRAY_CLASS;
const TEXT = REVIEW_TRAY_TEXT;

export type ReviewTrayOptions = {
  doc: Document;
  /** Brings the card itself into view: the tray only points at it and can't decide anything. */
  onFocus: (id: string) => void;
};

/**
 * Where to find the changes waiting for you: a list in the side rail on a wide panel and a dock
 * above the composer on a narrow one. Each row opens its card, the only place that can approve.
 */
export class ReviewTray extends Component {
  /** The dock above the composer; the rail is `root`. */
  readonly dock: HTMLElement;
  readonly #options: ReviewTrayOptions;
  readonly #tray: HTMLElement;
  #waiting: readonly PendingApproval[] = [];

  constructor(options: ReviewTrayOptions) {
    const { doc } = options;
    const tray = createElement(doc, 'div', { className: CLASS.tray, hidden: true });
    super(
      createElement(doc, 'aside', {
        className: CLASS.rail,
        hidden: true,
        attributes: { [DOM_ATTRIBUTE.ariaLabel]: TEXT.rail },
        children: [createElement(doc, 'div', { className: CLASS.railTitle, text: TEXT.rail }), tray],
      }),
    );
    this.#options = options;
    this.#tray = tray;
    this.dock = createElement(doc, 'div', { className: CLASS.dock, hidden: true });
  }

  /** At least one change is waiting for your decision. */
  get hasWaiting(): boolean {
    return this.#waiting.length > 0;
  }

  /** Shows the unresolved cards; only the ones waiting for you are listed. */
  show(cards: readonly PendingApproval[]): void {
    this.#waiting = waitingReviews(cards);
    // The rail earns its space only when there is a decision in it; otherwise the conversation
    // takes the full surface instead of carrying an empty dashboard.
    updateElement(this.root, { hidden: !this.hasWaiting });
    this.#renderList(this.#tray, CLASS.head, TEXT.head);
    this.#renderList(this.dock, CLASS.dockHead, dockHeading(this.#waiting));
  }

  #renderList(host: HTMLElement, headClass: string, heading: string): void {
    const target = host;
    updateElement(target, { hidden: !this.hasWaiting });
    if (!this.hasWaiting) return setChildren(target, []);

    const head = createElement(this.#options.doc, 'div', { className: headClass, text: heading });
    setChildren(target, [head, ...this.#waiting.map((card) => this.#createRow(card))]);
  }

  #createRow(card: PendingApproval): HTMLButtonElement {
    const { doc } = this.#options;
    const row = createButton(doc, {
      className: CLASS.item,
      title: TEXT.item(card.title),
      signal: this.signal,
      content: [
        createElement(doc, 'span', { className: CLASS.state, text: reviewStateLabel(card) }),
        createElement(doc, 'span', {
          className: CLASS.text,
          children: [
            createElement(doc, 'span', { className: CLASS.title, text: card.title }),
            createElement(doc, 'span', { className: CLASS.target, text: card.target }),
          ],
        }),
        icon(doc, 'chevron', REVIEW_TRAY_ICON_SIZE),
      ],
      onClick: () => this.#options.onFocus(card.id),
    });
    row.classList.toggle(CLASS.risk, isRiskyReview(card));
    return row;
  }
}
