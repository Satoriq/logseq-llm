import { icon } from '../../shared/icon-library/index';
import type { BridgeClient } from '../../transport/bridge-client/index';
import type { ApprovalView, BridgeEvent } from '../../contracts/plugin-contracts';
import type { ApprovalCard, ApprovalGroup, ChangeCardsOptions, PendingApproval } from './types';

export type { ChangeCardsOptions, PendingApproval } from './types';

/**
 * Change cards: one per proposed write.
 * - Manual: Reject / Apply / "Apply all" (this and every further change in this answer).
 *   A question for a cloud model is No / Yes, with its text folded. Neither that nor a change
 *   you spoke offers "Apply all": each answer covers only itself.
 * - Auto (autoApply, or after "Apply all"): progress ("Applying in 2s…", "7/25") and Abort.
 * - A finished card collapses to one line after 1 s; click the line to open or close it.
 * - Two or more cards in one answer sit in a group, "5 changes · ✓ 4 · ✗ 1", which collapses
 *   1 s after its last card finishes and opens and closes the same way.
 * Text only via textContent (see shared/markdown-renderer.ts).
 */

export const COLLAPSE_MS = 1000;

const isConsult = (approval: ApprovalView): boolean => approval.tool === 'consult_cloud';
const isBannedReview = (approval: ApprovalView): boolean => approval.body.kind === 'banned';

/**
 * A safe, presentation-only view of an approval that has not resolved yet.  Hosts can use this
 * for a review tray or badge, but decisions always stay on the original card.
 */
/** The nearest box around `element` that scrolls by itself, inside the panel only. */
export function scrollParent(element: HTMLElement): HTMLElement | null {
  const window = element.ownerDocument.defaultView;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const overflowY = window?.getComputedStyle(parent).overflowY ?? '';
    if ((overflowY === 'auto' || overflowY === 'scroll') && parent.scrollHeight > parent.clientHeight) return parent;
    if (parent.id === 'lsai-panel') return null;
  }
  return null;
}

export class ChangeCards {
  #doc: Document;
  #bridge: () => BridgeClient | null;
  #onChange: () => void;
  #cards = new Map<string, ApprovalCard>();
  #groups = new WeakMap<HTMLElement, ApprovalGroup>();
  #applyAllHint: string;
  #onPendingChange: (cards: readonly PendingApproval[]) => void;
  #dismissFinished: boolean;

  constructor(options: ChangeCardsOptions) {
    this.#applyAllHint = options.applyAllHint ?? 'Apply this and every other change in this answer without asking';
    this.#doc = options.doc;
    this.#bridge = options.bridge;
    this.#onChange = options.onChange;
    this.#onPendingChange = options.onPendingChange ?? (() => undefined);
    this.#dismissFinished = options.dismissFinished === true;
  }

  /** A snapshot rather than card DOM, so mirrors cannot accidentally approve a change. */
  pending(): readonly PendingApproval[] {
    return [...this.#cards.values()]
      .filter((card) => card.outcome === null)
      .map((card) => ({
        id: card.view.id,
        title: card.view.title,
        target: card.view.target,
        tool: card.view.tool,
        warnings: [...card.view.warnings],
        reviewable: card.view.auto !== true,
        kind: isConsult(card.view) ? 'consult' : isBannedReview(card.view) ? 'banned' : 'change',
        state: card.pending,
      }));
  }

  #notifyPending(): void {
    this.#onPendingChange(this.pending());
  }

  #h<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    const element = this.#doc.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  #button(className: string, text: string, title: string, onClick: () => void): HTMLButtonElement {
    const button = this.#h('button', className, text);
    button.type = 'button';
    button.title = title;
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      onClick();
    });
    return button;
  }

  #iconButton(className: string, title: string, onClick: () => void): HTMLButtonElement {
    const button = this.#button(className, '', title, onClick);
    button.setAttribute('aria-label', title);
    button.appendChild(icon(this.#doc, 'close', 14));
    return button;
  }

  #pre(className: string, text: string): HTMLElement {
    return this.#h('pre', `lsai-card-pre ${className}`, text);
  }

  /** "- a\n  - b" as the outline it stands for, rather than as Markdown source. */
  #outline(text: string, className: string): HTMLElement {
    const outline = this.#h('div', `lsai-outline ${className}`);
    for (const line of text.split('\n')) {
      const listItem = /^(\s*)-\s+(.*)$/.exec(line);
      const row = this.#h('div', 'lsai-outline-row', listItem ? listItem[2] : line.trimStart());
      row.style.paddingLeft = `${Math.floor((listItem?.[1]?.length ?? line.length - line.trimStart().length) / 2) * 14}px`;
      outline.appendChild(row);
    }
    return outline;
  }

  #group(container: HTMLElement): ApprovalGroup {
    let group = this.#groups.get(container);
    if (group && group.root.isConnected) return group;
    const root = this.#h('div', 'lsai-changes');
    const head = this.#button('lsai-changes-head', '', 'Show or hide these changes', () => {
      const open = root.classList.toggle('lsai-open');
      root.classList.toggle('lsai-collapsed', !open && createdGroup.cards.every((card) => card.outcome !== null));
    });
    head.hidden = true;
    const body = this.#h('div', 'lsai-changes-body');
    root.append(head, body);
    container.appendChild(root);
    const createdGroup: ApprovalGroup = { root, head, body, cards: [] };
    this.#groups.set(container, createdGroup);
    return createdGroup;
  }

  #updateGroup(group: ApprovalGroup): void {
    const cardCount = group.cards.length;
    group.head.hidden = cardCount < 2;
    if (cardCount < 2) return;
    const appliedCount = group.cards.filter((card) => card.outcome === 'applied').length;
    const notAppliedCount = group.cards.filter((card) => card.outcome !== null && card.outcome !== 'applied').length;
    const openCount = cardCount - appliedCount - notAppliedCount;
    // Only the latest shows, and anything still waiting for you: the rest are in the count.
    group.cards.forEach((card, index) => card.root.classList.toggle('lsai-older', card.outcome !== null && index < cardCount - 1));
    group.head.replaceChildren(this.#doc.createTextNode(`${cardCount} changes${appliedCount && (notAppliedCount || openCount) ? ` · ${appliedCount} applied` : ''}${notAppliedCount ? ` · ${notAppliedCount} not applied` : ''}${openCount ? ` · ${openCount} in progress` : ''}`), icon(this.#doc, 'chevron', 14));
    // A new change can arrive in that moment, and it mustn't be folded away with the rest.
    clearTimeout(group.timer);
    if (openCount === 0) {
      group.timer = setTimeout(() => {
        if (!group.root.classList.contains('lsai-open')) group.root.classList.add('lsai-collapsed');
      }, COLLAPSE_MS);
    } else {
      group.root.classList.remove('lsai-collapsed');
    }
  }

  /** Shows a card for a new approval (or a pending one after a reload). */
  show(approval: ApprovalView, container: HTMLElement): void {
    if (this.#cards.has(approval.id)) return;
    const group = this.#group(container);
    // An automatic change has nothing to decide, so it starts as one line.
    const root = this.#h('div', `lsai-card${approval.auto ? ' lsai-card-auto lsai-collapsed' : ''}`);
    const top = this.#h('div', 'lsai-card-top');
    const head = this.#button('lsai-card-head', '', 'Show or hide details', () => root.classList.toggle('lsai-collapsed'));
    const [verb = '', ...titleRest] = approval.title.split(' ');
    const title = this.#h('span', 'lsai-card-title');
    title.append(this.#h('b', 'lsai-step-verb', verb), this.#doc.createTextNode(` ${titleRest.join(' ')}`));
    const state = this.#h('span', 'lsai-card-state', approval.auto ? 'applying…' : 'waiting for you');
    head.append(title, state, icon(this.#doc, 'chevron', 14));
    top.appendChild(head);

    const body = this.#h('div', 'lsai-card-body');
    // A question to the cloud stays folded, as it can be long; you decide on the answer, not the wording.
    const folded = isConsult(approval);
    const preview: HTMLElement = folded ? this.#h('details', 'lsai-card-more') : body;
    if (folded) preview.appendChild(this.#h('summary', undefined, 'Show the question'));
    preview.appendChild(this.#h('div', 'lsai-card-target', approval.target));
    const approvalBody = approval.body;
    const diffs = approvalBody.kind === 'diffs' ? approvalBody.items : approvalBody.kind === 'diff' ? [{ before: approvalBody.before, after: approvalBody.after }] : null;
    if (diffs) {
      const diffList = this.#h('div', 'lsai-diffs');
      for (const diff of diffs) {
        const pair = this.#h('div', 'lsai-diffpair');
        pair.append(this.#pre('lsai-before', diff.before), this.#pre('lsai-after', diff.after));
        diffList.appendChild(pair);
      }
      preview.appendChild(diffList);
    } else if (approvalBody.kind === 'blocks' || approvalBody.kind === 'remove') {
      preview.appendChild(this.#outline(approvalBody.text, approvalBody.kind === 'remove' ? 'lsai-remove' : ''));
    } else if (approvalBody.kind === 'text') {
      preview.appendChild(this.#pre('', approvalBody.text));
    }
    const bannedList = approvalBody.kind === 'banned' ? this.#h('div', 'lsai-ban-list') : null;
    if (bannedList) preview.appendChild(bannedList);
    if (approval.warnings.length > 0) {
      const warningList = this.#h('ul', 'lsai-warnings');
      for (const warning of approval.warnings) warningList.appendChild(this.#h('li', undefined, `⚠ ${warning}`));
      preview.appendChild(warningList);
    }
    if (folded) body.appendChild(preview);
    const actions = this.#h('div', 'lsai-card-actions');
    const status = this.#h('div', 'lsai-card-status');
    body.append(status, actions);
    root.append(top, body);
    group.body.appendChild(root);

    const card: ApprovalCard = { view: approval, root, top, state, status, actions, group, outcome: null, pending: approval.auto ? 'applying' : 'waiting' };
    this.#cards.set(approval.id, card);
    group.cards.push(card);

    if (approval.auto) {
      // Auto: details folded away, progress in the head line, Abort while it can still help.
      const abort = this.#button('lsai-reject', 'Abort', 'Stop this change', () => void this.#send(card, 'abort'));
      actions.appendChild(abort);
      // On the line itself: the card is folded, and this is all there is to do.
      top.appendChild(actions);
      const graceMilliseconds = approval.graceMs ?? 0;
      if (graceMilliseconds > 0) {
        let secondsRemaining = Math.ceil(graceMilliseconds / 1000);
        state.textContent = `applying in ${secondsRemaining}s`;
        card.countdown = setInterval(() => {
          secondsRemaining -= 1;
          if (secondsRemaining > 0) state.textContent = `applying in ${secondsRemaining}s`;
          else clearInterval(card.countdown);
        }, 1000);
      }
    } else if (bannedList && approval.body.kind === 'banned') {
      this.#bannedChoices(card, bannedList, approval.body.items);
    } else if (isConsult(approval)) {
      const rejectButton = this.#button('lsai-reject', 'No', 'Keep this on your Mac', () => void this.#send(card, 'reject'));
      const applyButton = this.#button('lsai-apply', 'Yes', 'Send the question to the cloud model', () => void this.#send(card, 'apply'));
      actions.append(rejectButton, applyButton);
    } else {
      const note = this.#h('input', 'lsai-note');
      note.type = 'text';
      note.placeholder = 'Note if you reject';
      const reject = this.#button('lsai-reject', 'Reject', 'Do not make this change', () => void this.#send(card, 'reject', note.value.trim()));
      const applyAllButton = this.#button('lsai-apply-all', 'Apply all', this.#applyAllHint, () => void this.#send(card, 'apply-all'));
      const applyButton = this.#button('lsai-apply', approval.tool === 'remove_blocks' || approval.tool === 'remove_pages' ? 'Delete' : 'Apply', 'Make this change in your graph (⌘↩)', () => void this.#send(card, 'apply'));
      actions.append(note, reject, ...(approval.alwaysAsk ? [] : [applyAllButton]), applyButton);
    }
    this.#updateGroup(group);
    this.#notifyPending();
    this.#onChange();
  }

  /**
   * A banned-words card: each block gets Deny or Accept. One block is answered by its own click;
   * with several, Send waits until every block has an answer (or use Deny all / Accept all).
   * Abort question stops the whole question. None of these is `.lsai-apply`, so ⌘↩ never accepts.
   */
  #bannedChoices(card: ApprovalCard, list: HTMLElement, items: readonly { id: string; text: string; matches: string[] }[]): void {
    const choices = new Map<string, boolean>();
    const single = items.length === 1;
    const sendButton = this.#button('lsai-primary lsai-ban-send', 'Send', 'Send the blocks you accepted; the denied ones are left out', () => {
      void this.#send(card, 'apply', undefined, items.filter((item) => choices.get(item.id) === true).map((item) => item.id));
    });
    sendButton.disabled = true;
    const update = (): void => {
      sendButton.disabled = choices.size < items.length;
    };
    for (const item of items) {
      const row = this.#h('div', 'lsai-ban-item');
      const matches = this.#h('div', 'lsai-ban-matches', `Matches: ${item.matches.join(', ')}`);
      const choiceRow = this.#h('div', 'lsai-ban-choice');
      const deny = this.#button('lsai-reject lsai-ban-deny', 'Deny', 'Keep this block from the model', () => choose(false));
      const accept = this.#button('lsai-apply-all lsai-ban-accept', 'Accept', 'Send this block to the model', () => choose(true));
      const choose = (accepted: boolean): void => {
        if (single) {
          void this.#send(card, accepted ? 'apply' : 'reject', undefined, accepted ? [item.id] : []);
          return;
        }
        choices.set(item.id, accepted);
        deny.setAttribute('aria-pressed', String(!accepted));
        accept.setAttribute('aria-pressed', String(accepted));
        row.classList.toggle('lsai-ban-accepted', accepted);
        row.classList.toggle('lsai-ban-denied', !accepted);
        update();
      };
      choiceRow.append(deny, accept);
      row.append(this.#pre('lsai-ban-text', item.text), matches, choiceRow);
      list.appendChild(row);
    }
    const abort = this.#button('lsai-reject lsai-ban-abort', 'Abort question', 'Stop this question; nothing more is sent to the model', () => void this.#send(card, 'abort'));
    if (single) {
      card.actions.append(abort);
      return;
    }
    const denyAll = this.#button('lsai-reject', 'Deny all', 'Keep every block on this card from the model', () => void this.#send(card, 'reject'));
    const acceptAll = this.#button('lsai-apply-all', 'Accept all', 'Send every block on this card to the model', () => void this.#send(card, 'apply', undefined, items.map((item) => item.id)));
    card.actions.append(abort, denyAll, acceptAll, sendButton);
  }

  async #send(card: ApprovalCard, decision: 'apply' | 'reject' | 'apply-all' | 'abort', note?: string, accepted?: readonly string[]): Promise<void> {
    const buttons = [...card.root.querySelectorAll<HTMLButtonElement>('.lsai-card-actions button, .lsai-ban-choice button')];
    for (const button of buttons) button.disabled = true;
    const wasPending = card.pending;
    card.pending = 'applying';
    this.#notifyPending();
    const banned = isBannedReview(card.view);
    card.state.textContent = decision === 'reject' ? (banned ? 'denying…' : 'rejecting…') : decision === 'abort' ? (banned ? 'stopping…' : 'aborting…') : banned || isConsult(card.view) ? 'sending…' : 'applying…';
    try {
      await this.#bridge()?.decide(card.view.id, decision, note || undefined, accepted);
    } catch (error) {
      card.status.textContent = `Could not send your answer: ${(error as Error).message}`;
      for (const button of buttons) button.disabled = false;
      card.pending = wasPending;
      this.#notifyPending();
    }
  }

  /** Handles approval.* events. Returns true if the event was one of ours. */
  onEvent(event: BridgeEvent, container: () => HTMLElement): boolean {
    switch (event.type) {
      case 'approval.request':
        this.show(event.data as unknown as ApprovalView, container());
        return true;
      case 'approval.applying': {
        const card = this.#cards.get(String(event.data.id));
        if (!card) return true;
        clearInterval(card.countdown);
        card.pending = 'applying';
        card.state.textContent = isConsult(card.view) ? 'waiting for the answer…' : 'applying…';
        // Abort can only stop a batch between items; a single change runs in one step.
        const isBatch = (card.view.body.kind === 'diffs' && card.view.body.items.length > 1) || card.view.tool === 'remove_pages';
        if (!isBatch) card.actions.replaceChildren();
        this.#notifyPending();
        return true;
      }
      case 'approval.progress': {
        const card = this.#cards.get(String(event.data.id));
        if (card) card.state.textContent = `${String(event.data.done)}/${String(event.data.total)}`;
        return true;
      }
      case 'approval.resolved': {
        const card = this.#cards.get(String(event.data.id));
        if (!card) return true;
        clearInterval(card.countdown);
        const outcome = String(event.data.outcome);
        const detail = String(event.data.detail ?? '');
        card.outcome = outcome;
        const banned = isBannedReview(card.view);
        card.state.textContent =
          banned
            ? outcome === 'applied' ? 'sent with your choices' : outcome === 'aborted' ? 'question stopped' : 'nothing sent'
            : outcome === 'applied'
            ? isConsult(card.view) ? 'answered' : 'applied'
            : outcome === 'aborted'
              ? `aborted${detail && detail !== 'aborted' ? ` (${detail})` : ''}`
              : outcome === 'failed'
                ? 'failed'
                : isConsult(card.view) ? 'not sent' : 'not applied';
        card.status.textContent = outcome === 'failed' ? `Failed: ${detail}` : banned ? detail : outcome === 'applied' && !card.view.auto ? `Done: ${detail}` : '';
        card.actions.replaceChildren();
        for (const choiceRow of card.root.querySelectorAll('.lsai-ban-choice')) choiceRow.remove();
        if (this.#dismissFinished && !card.top.querySelector('.lsai-card-dismiss')) {
          card.top.appendChild(this.#iconButton('lsai-icon lsai-card-dismiss', 'Dismiss this finished change', () => this.drop(card.view.id)));
        }
        card.root.classList.add(`lsai-card-${outcome}`, 'lsai-done');
        // Finished: fold to one line after a moment (click it to open again).
        setTimeout(() => card.root.classList.add('lsai-collapsed'), COLLAPSE_MS);
        this.#updateGroup(card.group);
        this.#notifyPending();
        return true;
      }
      default:
        return false;
    }
  }

  #waiting(): HTMLButtonElement | null {
    for (const card of this.#cards.values()) {
      const applyButton = card.actions.querySelector<HTMLButtonElement>('.lsai-apply:not(:disabled)');
      if (applyButton) return applyButton;
    }
    return null;
  }

  /** Answers yes to the oldest card still waiting. False if there's none. */
  applyWaiting(): boolean {
    const applyButton = this.#waiting();
    applyButton?.click();
    return applyButton !== null;
  }

  /** Opens, scrolls to, and focuses the source card for an item shown in a review tray. */
  focus(id: string): boolean {
    const card = this.#cards.get(id);
    if (!card) return false;
    card.root.classList.remove('lsai-collapsed');
    const reducedMotion = this.#doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    // Not scrollIntoView: it scrolls every ancestor too, Logseq's own layout included, which
    // shifts the app up and leaves an empty strip at the bottom. Only the card's own list moves.
    const scroller = scrollParent(card.root);
    if (scroller) {
      const scrollerBounds = scroller.getBoundingClientRect();
      const cardBounds = card.root.getBoundingClientRect();
      const scrollTop = scroller.scrollTop + (cardBounds.top - scrollerBounds.top) - Math.max(0, (scrollerBounds.height - cardBounds.height) / 2);
      scroller.scrollTo({ top: Math.max(0, scrollTop), behavior: reducedMotion ? 'auto' : 'smooth' });
    }
    const head = card.root.querySelector<HTMLButtonElement>('.lsai-card-head');
    if (head) head.focus({ preventScroll: true });
    else {
      card.root.tabIndex = -1;
      card.root.focus({ preventScroll: true });
    }
    return true;
  }

  /** Takes a finished card off the screen. */
  drop(id: string): void {
    const card = this.#cards.get(id);
    if (!card || card.outcome === null) return;
    this.#cards.delete(id);
    card.root.remove();
    card.group.cards = card.group.cards.filter((otherCard) => otherCard !== card);
    if (card.group.cards.length === 0) card.group.root.remove();
    else this.#updateGroup(card.group);
  }

  clear(): void {
    for (const card of this.#cards.values()) clearInterval(card.countdown);
    this.#cards.clear();
    this.#notifyPending();
  }
}
