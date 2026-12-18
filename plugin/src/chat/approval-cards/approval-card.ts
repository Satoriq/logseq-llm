import { createButton } from '../../shared/dom/buttons.ts';
import { classNames } from '../../shared/dom/class-names.ts';
import { setChildren, updateElement, createElement } from '../../shared/dom/element.ts';
import { icon } from '../../shared/icon-library/index';
import type { ApprovalOutcome } from '../../../../core/src/contracts/approval.ts';
import type { ApprovalView } from '../../contracts/plugin-contracts';
import {
  APPROVAL_CLASS,
  APPROVAL_TEXT,
  CARD_ICON_SIZE,
  COLLAPSE_MS,
  COUNTDOWN_TICK_MS,
  outcomeClass,
} from './approval-cards-constants.ts';
import { cardPreview } from './approval-card-preview.ts';
import {
  applyingState,
  approvalKind,
  canUndo,
  headTitle,
  isBatch,
  pendingApproval,
  resolvedState,
  resolvedStatus,
  splitTitle,
  type ApprovalKind,
} from './approval-card-view.ts';
import type { ApprovalGroup, GroupedCard } from './approval-group.ts';
import type { PendingApproval } from './types';

/**
 * One proposed change, question or banned-words review, and the answers it offers. It owns its
 * DOM and state; `ChangeCards` decides which answers it gets and sends them.
 */
export class ApprovalCard implements GroupedCard {
  readonly view: ApprovalView;
  readonly kind: ApprovalKind;
  readonly group: ApprovalGroup;
  readonly root: HTMLElement;
  /** Where a banned-words card lists its blocks, each with Deny and Accept. */
  readonly bannedList: HTMLElement | null;
  readonly #doc: Document;
  readonly #top: HTMLElement;
  readonly #head: HTMLButtonElement;
  readonly #state: HTMLElement;
  readonly #status: HTMLElement;
  readonly #actions: HTMLElement;
  readonly #choiceRows: HTMLElement[] = [];
  #applyButton: HTMLButtonElement | null = null;
  #outcome: ApprovalOutcome | null = null;
  #pending: PendingApproval['state'];
  #countdown: ReturnType<typeof setInterval> | undefined;
  #isDismissible = false;

  constructor(doc: Document, view: ApprovalView, group: ApprovalGroup) {
    this.#doc = doc;
    this.view = view;
    this.kind = approvalKind(view);
    this.group = group;
    const isAuto = view.auto === true;
    this.#pending = isAuto ? 'applying' : 'waiting';
    // An automatic change has nothing to decide, so it starts as one line.
    this.root = createElement(doc, 'div', {
      className: classNames(APPROVAL_CLASS.card, {
        [APPROVAL_CLASS.cardAuto]: isAuto,
        [APPROVAL_CLASS.collapsed]: isAuto,
      }),
    });
    this.#state = createElement(doc, 'span', {
      className: APPROVAL_CLASS.state,
      text: isAuto ? APPROVAL_TEXT.applying : APPROVAL_TEXT.waiting,
    });
    this.#head = this.#headButton();
    this.#top = createElement(doc, 'div', { className: APPROVAL_CLASS.top, children: [this.#head] });
    this.#status = createElement(doc, 'div', { className: APPROVAL_CLASS.status });
    this.#actions = createElement(doc, 'div', { className: APPROVAL_CLASS.actions });
    const preview = cardPreview(doc, view);
    this.bannedList = preview.bannedList;
    const body = createElement(doc, 'div', {
      className: APPROVAL_CLASS.body,
      children: this.#previewIn(preview.children),
    });
    body.append(this.#status, this.#actions);
    this.root.append(this.#top, body);
    group.add(this);
  }

  get outcome(): ApprovalOutcome | null {
    return this.#outcome;
  }

  /** A snapshot of an unfinished card, or null once it has an outcome. */
  pendingSnapshot(): PendingApproval | null {
    return this.#outcome === null ? pendingApproval(this.view, this.#pending) : null;
  }

  /** Adds answers; the one marked `isApply` is what ⌘↩ presses. */
  addActions(nodes: readonly (Node | null)[], applyButton: HTMLButtonElement | null = null): void {
    for (const node of nodes) if (node) this.#actions.append(node);
    this.#applyButton = applyButton;
  }

  /** A banned-words block's Deny and Accept: disabled with the other answers, and gone once the card finishes. */
  addChoiceRow(row: HTMLElement): void {
    this.#choiceRows.push(row);
  }

  /** An automatic change: its Abort sits on the head line, as the card is folded. */
  moveActionsToTop(): void {
    this.#top.append(this.#actions);
  }

  /** "applying in 3s", counting down while you can still Abort. */
  startCountdown(graceMs: number): void {
    let secondsLeft = Math.ceil(graceMs / COUNTDOWN_TICK_MS);
    updateElement(this.#state, { text: APPROVAL_TEXT.applyingIn(secondsLeft) });
    this.#countdown = setInterval(() => {
      secondsLeft -= 1;
      if (secondsLeft > 0) updateElement(this.#state, { text: APPROVAL_TEXT.applyingIn(secondsLeft) });
      else this.stop();
    }, COUNTDOWN_TICK_MS);
  }

  stop(): void {
    clearInterval(this.#countdown);
  }

  /** Disables the answers while one is on its way; returns how to undo that if sending fails. */
  startAnswer(stateText: string): (message: string) => void {
    const buttons = this.#answerButtons();
    for (const button of buttons) button.disabled = true;
    const previous = this.#pending;
    this.#pending = 'applying';
    updateElement(this.#state, { text: stateText });

    return (message) => {
      updateElement(this.#status, { text: APPROVAL_TEXT.sendFailed(message) });
      for (const button of buttons) button.disabled = false;
      this.#pending = previous;
    };
  }

  /** The change started; Abort stays only for a batch, which can stop between items. */
  showApplying(): void {
    this.stop();
    this.#pending = 'applying';
    updateElement(this.#state, { text: applyingState(this.kind) });
    if (!isBatch(this.view)) setChildren(this.#actions, []);
  }

  showProgress(done: number, total: number): void {
    updateElement(this.#state, { text: APPROVAL_TEXT.progress(done, total) });
  }

  /** Shows the outcome and folds the card a moment later; `dismiss` lets a host remove it at once. */
  showOutcome(outcome: ApprovalOutcome, detail: string, dismiss: HTMLButtonElement | null): void {
    this.stop();
    if (this.#outcome) this.root.classList.remove(outcomeClass(this.#outcome));

    this.#outcome = outcome;
    // "Remembered: …" already says it was applied.
    updateElement(this.#state, { text: canUndo(this.view, outcome) ? '' : resolvedState(this.kind, outcome, detail) });
    updateElement(this.#status, { text: resolvedStatus(this.view, outcome, detail) });
    setChildren(this.#actions, []);
    for (const row of this.#choiceRows) row.remove();

    if (dismiss && !this.#isDismissible) {
      this.#isDismissible = true;
      this.#top.append(dismiss);
    }

    this.root.classList.add(outcomeClass(outcome), APPROVAL_CLASS.done);
    setTimeout(() => this.root.classList.add(APPROVAL_CLASS.collapsed), COLLAPSE_MS);
  }

  /** Something went wrong after the card finished: opens it, as the message is in its body. */
  showProblem(message: string): void {
    updateElement(this.#status, { text: message });
    this.reveal();
  }

  /** The Apply (or Yes) button while it can still be pressed. */
  waitingApplyButton(): HTMLButtonElement | null {
    const button = this.#applyButton;
    return button && !button.disabled && this.#actions.contains(button) ? button : null;
  }

  /** Opens the card and puts the keyboard on its head line, without scrolling anything. */
  reveal(): void {
    this.root.classList.remove(APPROVAL_CLASS.collapsed);
  }

  focusHead(): void {
    this.#head.focus({ preventScroll: true });
  }

  #headButton(): HTMLButtonElement {
    const { verb, rest } = splitTitle(headTitle(this.view));
    const title = createElement(this.#doc, 'span', {
      className: APPROVAL_CLASS.title,
      children: [
        createElement(this.#doc, 'b', { className: APPROVAL_CLASS.verb, text: verb }),
        this.#doc.createTextNode(rest),
      ],
    });
    return createButton(this.#doc, {
      className: APPROVAL_CLASS.head,
      title: APPROVAL_TEXT.cardToggleTitle,
      content: [title, this.#state, icon(this.#doc, 'chevron', CARD_ICON_SIZE)],
      stopsPropagation: true,
      onClick: () => this.root.classList.toggle(APPROVAL_CLASS.collapsed),
    });
  }

  /** A question to the cloud stays folded, as it can be long; you decide on the answer, not the wording. */
  #previewIn(children: readonly (HTMLElement | null)[]): (HTMLElement | null)[] {
    if (this.kind !== 'consult') return [...children];

    const summary = createElement(this.#doc, 'summary', { text: APPROVAL_TEXT.showQuestion });
    return [createElement(this.#doc, 'details', { className: APPROVAL_CLASS.more, children: [summary, ...children] })];
  }

  #answerButtons(): HTMLButtonElement[] {
    return [this.#actions, ...this.#choiceRows].flatMap((container) => [...container.querySelectorAll('button')]);
  }
}
