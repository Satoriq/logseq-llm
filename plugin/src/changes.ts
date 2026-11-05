import { icon } from './icons';
import type { BridgeClient } from './bridge';
import type { ApprovalView, BridgeEvent } from './types';

/**
 * Change cards: one per proposed write.
 * - Manual: Reject / Apply / "Apply all" (this and every further change in this answer).
 *   A question for a cloud model is No / Yes, with its text folded. Neither that nor a change
 *   you spoke offers "Apply all": each answer covers only itself.
 * - Auto (autoApply, or after "Apply all"): progress ("Applying in 2s…", "7/25") and Abort.
 * - A finished card collapses to one line after 1 s; click the line to open or close it.
 * - Two or more cards in one answer sit in a group, "5 changes · ✓ 4 · ✗ 1", which collapses
 *   1 s after its last card finishes and opens and closes the same way.
 * Text only via textContent (see render.ts).
 */

export const COLLAPSE_MS = 1000;

const isConsult = (a: ApprovalView): boolean => a.tool === 'consult_cloud';

type Card = {
  view: ApprovalView;
  root: HTMLElement;
  state: HTMLElement;
  status: HTMLElement;
  actions: HTMLElement;
  group: Group;
  outcome: string | null;
  countdown?: ReturnType<typeof setInterval>;
};

type Group = { root: HTMLElement; head: HTMLButtonElement; body: HTMLElement; cards: Card[]; timer?: ReturnType<typeof setTimeout> };

export class ChangeCards {
  #doc: Document;
  #bridge: () => BridgeClient | null;
  #onChange: () => void;
  #cards = new Map<string, Card>();
  #groups = new WeakMap<HTMLElement, Group>();
  #applyAllHint: string;

  constructor(opts: { doc: Document; bridge: () => BridgeClient | null; onChange: () => void; applyAllHint?: string }) {
    this.#applyAllHint = opts.applyAllHint ?? 'Apply this and every other change in this answer without asking';
    this.#doc = opts.doc;
    this.#bridge = opts.bridge;
    this.#onChange = opts.onChange;
  }

  #h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
    const e = this.#doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  #button(cls: string, text: string, title: string, onClick: () => void): HTMLButtonElement {
    const b = this.#h('button', cls, text);
    b.type = 'button';
    b.title = title;
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  #pre(cls: string, text: string): HTMLElement {
    return this.#h('pre', `lsai-card-pre ${cls}`, text);
  }

  /** "- a\n  - b" as the outline it stands for, rather than as Markdown source. */
  #outline(text: string, cls: string): HTMLElement {
    const box = this.#h('div', `lsai-outline ${cls}`);
    for (const line of text.split('\n')) {
      const m = /^(\s*)-\s+(.*)$/.exec(line);
      const row = this.#h('div', 'lsai-outline-row', m ? m[2] : line.trimStart());
      row.style.paddingLeft = `${Math.floor((m?.[1]?.length ?? line.length - line.trimStart().length) / 2) * 14}px`;
      box.appendChild(row);
    }
    return box;
  }

  #group(container: HTMLElement): Group {
    let g = this.#groups.get(container);
    if (g && g.root.isConnected) return g;
    const root = this.#h('div', 'lsai-changes');
    const head = this.#button('lsai-changes-head', '', 'Show or hide these changes', () => {
      const open = root.classList.toggle('lsai-open');
      root.classList.toggle('lsai-collapsed', !open && made.cards.every((c) => c.outcome !== null));
    });
    head.hidden = true;
    const body = this.#h('div', 'lsai-changes-body');
    root.append(head, body);
    container.appendChild(root);
    const made: Group = { root, head, body, cards: [] };
    this.#groups.set(container, made);
    return made;
  }

  #updateGroup(g: Group): void {
    const n = g.cards.length;
    g.head.hidden = n < 2;
    if (n < 2) return;
    const ok = g.cards.filter((c) => c.outcome === 'applied').length;
    const bad = g.cards.filter((c) => c.outcome !== null && c.outcome !== 'applied').length;
    const open = n - ok - bad;
    // Only the latest shows, and anything still waiting for you: the rest are in the count.
    g.cards.forEach((c, i) => c.root.classList.toggle('lsai-older', c.outcome !== null && i < n - 1));
    g.head.replaceChildren(this.#doc.createTextNode(`${n} changes${ok && (bad || open) ? ` · ${ok} applied` : ''}${bad ? ` · ${bad} not applied` : ''}${open ? ` · ${open} in progress` : ''}`), icon(this.#doc, 'chevron', 14));
    // A new change can arrive in that moment, and it mustn't be folded away with the rest.
    clearTimeout(g.timer);
    if (open === 0) {
      g.timer = setTimeout(() => {
        if (!g.root.classList.contains('lsai-open')) g.root.classList.add('lsai-collapsed');
      }, COLLAPSE_MS);
    } else {
      g.root.classList.remove('lsai-collapsed');
    }
  }

  /** Shows a card for a new approval (or a pending one after a reload). */
  show(a: ApprovalView, container: HTMLElement): void {
    if (this.#cards.has(a.id)) return;
    const group = this.#group(container);
    // An automatic change has nothing to decide, so it starts as one line.
    const root = this.#h('div', `lsai-card${a.auto ? ' lsai-card-auto lsai-collapsed' : ''}`);
    const top = this.#h('div', 'lsai-card-top');
    const head = this.#button('lsai-card-head', '', 'Show or hide details', () => root.classList.toggle('lsai-collapsed'));
    const [verb = '', ...rest] = a.title.split(' ');
    const title = this.#h('span', 'lsai-card-title');
    title.append(this.#h('b', 'lsai-step-verb', verb), this.#doc.createTextNode(` ${rest.join(' ')}`));
    const state = this.#h('span', 'lsai-card-state', a.auto ? 'applying…' : 'waiting for you');
    head.append(title, state, icon(this.#doc, 'chevron', 14));
    top.appendChild(head);

    const body = this.#h('div', 'lsai-card-body');
    // A question to the cloud stays folded, as it can be long; you decide on the answer, not the wording.
    const folded = isConsult(a);
    const preview: HTMLElement = folded ? this.#h('details', 'lsai-card-more') : body;
    if (folded) preview.appendChild(this.#h('summary', undefined, 'Show the question'));
    preview.appendChild(this.#h('div', 'lsai-card-target', a.target));
    const b = a.body;
    const pairs = b.kind === 'diffs' ? b.items : b.kind === 'diff' ? [{ before: b.before, after: b.after }] : null;
    if (pairs) {
      const box = this.#h('div', 'lsai-diffs');
      for (const d of pairs) {
        const pair = this.#h('div', 'lsai-diffpair');
        pair.append(this.#pre('lsai-before', d.before), this.#pre('lsai-after', d.after));
        box.appendChild(pair);
      }
      preview.appendChild(box);
    } else if (b.kind === 'blocks' || b.kind === 'remove') {
      preview.appendChild(this.#outline(b.text, b.kind === 'remove' ? 'lsai-remove' : ''));
    } else if (b.kind === 'text') {
      preview.appendChild(this.#pre('', b.text));
    }
    if (a.warnings.length > 0) {
      const ul = this.#h('ul', 'lsai-warnings');
      for (const w of a.warnings) ul.appendChild(this.#h('li', undefined, `⚠ ${w}`));
      preview.appendChild(ul);
    }
    if (folded) body.appendChild(preview);
    const actions = this.#h('div', 'lsai-card-actions');
    const status = this.#h('div', 'lsai-card-status');
    body.append(status, actions);
    root.append(top, body);
    group.body.appendChild(root);

    const card: Card = { view: a, root, state, status, actions, group, outcome: null };
    this.#cards.set(a.id, card);
    group.cards.push(card);

    if (a.auto) {
      // Auto: details folded away, progress in the head line, Abort while it can still help.
      const abort = this.#button('lsai-reject', 'Abort', 'Stop this change', () => void this.#send(card, 'abort'));
      actions.appendChild(abort);
      // On the line itself: the card is folded, and this is all there is to do.
      top.appendChild(actions);
      const grace = a.graceMs ?? 0;
      if (grace > 0) {
        let left = Math.ceil(grace / 1000);
        state.textContent = `applying in ${left}s`;
        card.countdown = setInterval(() => {
          left -= 1;
          if (left > 0) state.textContent = `applying in ${left}s`;
          else clearInterval(card.countdown);
        }, 1000);
      }
    } else if (isConsult(a)) {
      const no = this.#button('lsai-reject', 'No', 'Keep this on your Mac', () => void this.#send(card, 'reject'));
      const yes = this.#button('lsai-apply', 'Yes', 'Send the question to the cloud model', () => void this.#send(card, 'apply'));
      actions.append(no, yes);
    } else {
      const note = this.#h('input', 'lsai-note');
      note.type = 'text';
      note.placeholder = 'Note if you reject';
      const reject = this.#button('lsai-reject', 'Reject', 'Do not make this change', () => void this.#send(card, 'reject', note.value.trim()));
      const all = this.#button('lsai-apply-all', 'Apply all', this.#applyAllHint, () => void this.#send(card, 'apply-all'));
      const apply = this.#button('lsai-apply', a.tool === 'remove_blocks' ? 'Delete' : 'Apply', 'Make this change in your graph (⌘↩)', () => void this.#send(card, 'apply'));
      actions.append(note, reject, ...(a.alwaysAsk ? [] : [all]), apply);
    }
    this.#updateGroup(group);
    this.#onChange();
  }

  async #send(card: Card, decision: 'apply' | 'reject' | 'apply-all' | 'abort', note?: string): Promise<void> {
    const buttons = [...card.actions.querySelectorAll('button')];
    for (const x of buttons) x.disabled = true;
    card.state.textContent = decision === 'reject' ? 'rejecting…' : decision === 'abort' ? 'aborting…' : isConsult(card.view) ? 'sending…' : 'applying…';
    try {
      await this.#bridge()?.decide(card.view.id, decision, note || undefined);
    } catch (err) {
      card.status.textContent = `Could not send your answer: ${(err as Error).message}`;
      for (const x of buttons) x.disabled = false;
    }
  }

  /** Handles approval.* events. Returns true if the event was one of ours. */
  onEvent(ev: BridgeEvent, container: () => HTMLElement): boolean {
    switch (ev.type) {
      case 'approval.request':
        this.show(ev.data as unknown as ApprovalView, container());
        return true;
      case 'approval.applying': {
        const c = this.#cards.get(String(ev.data.id));
        if (!c) return true;
        clearInterval(c.countdown);
        c.state.textContent = isConsult(c.view) ? 'waiting for the answer…' : 'applying…';
        // Abort can only stop a batch between items; a single change runs in one step.
        const batch = c.view.body.kind === 'diffs' && c.view.body.items.length > 1;
        if (!batch) c.actions.replaceChildren();
        return true;
      }
      case 'approval.progress': {
        const c = this.#cards.get(String(ev.data.id));
        if (c) c.state.textContent = `${String(ev.data.done)}/${String(ev.data.total)}`;
        return true;
      }
      case 'approval.resolved': {
        const c = this.#cards.get(String(ev.data.id));
        if (!c) return true;
        clearInterval(c.countdown);
        const outcome = String(ev.data.outcome);
        const detail = String(ev.data.detail ?? '');
        c.outcome = outcome;
        c.state.textContent =
          outcome === 'applied'
            ? isConsult(c.view) ? 'answered' : 'applied'
            : outcome === 'aborted'
              ? `aborted${detail && detail !== 'aborted' ? ` (${detail})` : ''}`
              : outcome === 'failed'
                ? 'failed'
                : isConsult(c.view) ? 'not sent' : 'not applied';
        c.status.textContent = outcome === 'failed' ? `Failed: ${detail}` : outcome === 'applied' && !c.view.auto ? `Done: ${detail}` : '';
        c.actions.replaceChildren();
        c.root.classList.add(`lsai-card-${outcome}`, 'lsai-done');
        // Finished: fold to one line after a moment (click it to open again).
        setTimeout(() => c.root.classList.add('lsai-collapsed'), COLLAPSE_MS);
        this.#updateGroup(c.group);
        return true;
      }
      default:
        return false;
    }
  }

  #waiting(): HTMLButtonElement | null {
    for (const c of this.#cards.values()) {
      const apply = c.actions.querySelector<HTMLButtonElement>('.lsai-apply:not(:disabled)');
      if (apply) return apply;
    }
    return null;
  }

  /** Answers yes to the oldest card still waiting. False if there's none. */
  applyWaiting(): boolean {
    const apply = this.#waiting();
    apply?.click();
    return apply !== null;
  }

  /** Brings the keyboard to the cards, so ⌘↩ works from wherever you were. */
  focusWaiting(): void {
    const card = this.#waiting()?.closest<HTMLElement>('.lsai-card');
    if (!card) return;
    card.tabIndex = -1;
    card.focus();
  }

  /** Takes a finished card off the screen. */
  drop(id: string): void {
    const c = this.#cards.get(id);
    if (!c || c.outcome === null) return;
    this.#cards.delete(id);
    c.root.remove();
    c.group.cards = c.group.cards.filter((x) => x !== c);
    if (c.group.cards.length === 0) c.group.root.remove();
    else this.#updateGroup(c.group);
  }

  clear(): void {
    for (const c of this.#cards.values()) clearInterval(c.countdown);
    this.#cards.clear();
  }
}
