import { createButton } from '../../shared/dom/buttons.ts';
import { setChildren, updateElement, createElement } from '../../shared/dom/element.ts';
import { icon } from '../../shared/icon-library/index';
import type { ApprovalOutcome } from '../../../../core/src/contracts/approval.ts';
import { APPROVAL_CLASS, APPROVAL_TEXT, CARD_ICON_SIZE, COLLAPSE_MS } from './approval-cards-constants.ts';
import { groupSummary } from './approval-card-view.ts';

/** What the group needs of each card in it. */
export type GroupedCard = { readonly root: HTMLElement; readonly outcome: ApprovalOutcome | null };

/**
 * The cards of one answer. Two or more get a summary line, "5 changes · 4 applied · 1 not applied",
 * that opens and closes them; the group folds 1 s after its last card finishes.
 */
export class ApprovalGroup {
  readonly root: HTMLElement;
  readonly body: HTMLElement;
  readonly #doc: Document;
  readonly #head: HTMLButtonElement;
  #cards: GroupedCard[] = [];
  #foldTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(doc: Document) {
    this.#doc = doc;
    this.root = createElement(doc, 'div', { className: APPROVAL_CLASS.group });
    this.#head = createButton(doc, {
      className: APPROVAL_CLASS.groupHead,
      title: APPROVAL_TEXT.groupToggleTitle,
      content: [],
      stopsPropagation: true,
      onClick: () => this.#toggle(),
    });
    updateElement(this.#head, { hidden: true });
    this.body = createElement(doc, 'div', { className: APPROVAL_CLASS.groupBody });
    this.root.append(this.#head, this.body);
  }

  add(card: GroupedCard): void {
    this.#cards.push(card);
    this.body.append(card.root);
  }

  /** Takes a card out; the group leaves with its last one. */
  remove(card: GroupedCard): void {
    this.#cards = this.#cards.filter((other) => other !== card);
    if (this.#cards.length === 0) this.root.remove();
    else this.refreshSummary();
  }

  /** Redraws the summary after a card was added or finished. */
  refreshSummary(): void {
    const count = this.#cards.length;
    updateElement(this.#head, { hidden: count < 2 });
    if (count < 2) return;

    const summary = groupSummary(this.#cards.map((card) => card.outcome));
    // Only the latest shows, and anything still waiting for you: the rest are in the count.
    this.#cards.forEach((card, index) =>
      card.root.classList.toggle(APPROVAL_CLASS.older, card.outcome !== null && index < count - 1),
    );
    setChildren(this.#head, [this.#doc.createTextNode(summary.text), icon(this.#doc, 'chevron', CARD_ICON_SIZE)]);
    // A new change can arrive in that moment, and it mustn't be folded away with the rest.
    clearTimeout(this.#foldTimer);

    if (summary.open > 0) {
      this.root.classList.remove(APPROVAL_CLASS.collapsed);
      return;
    }

    this.#foldTimer = setTimeout(() => {
      if (!this.root.classList.contains(APPROVAL_CLASS.groupOpen)) this.root.classList.add(APPROVAL_CLASS.collapsed);
    }, COLLAPSE_MS);
  }

  #toggle(): void {
    const isOpen = this.root.classList.toggle(APPROVAL_CLASS.groupOpen);
    const isFinished = this.#cards.every((card) => card.outcome !== null);
    this.root.classList.toggle(APPROVAL_CLASS.collapsed, !isOpen && isFinished);
  }
}
