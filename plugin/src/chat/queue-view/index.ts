import { Component } from '../../shared/dom/component.ts';
import { setChildren, updateElement, createElement } from '../../shared/dom/element.ts';
import type { QueuedTurn } from '../../contracts/plugin-contracts.ts';
import { placeQueued, withoutQueued } from './queue-order.ts';
import { QUEUE_CLASS, QUEUE_TEXT } from './queue-view-constants.ts';

/**
 * The requests waiting for the reply before them. A queued request is not in the transcript
 * until it starts, so this list under the transcript is the only place it shows.
 */
export class QueueView extends Component {
  readonly #doc: Document;
  #items: readonly QueuedTurn[] = [];

  constructor(doc: Document) {
    super(createElement(doc, 'div', { className: QUEUE_CLASS.root, hidden: true }));
    this.#doc = doc;
  }

  get size(): number {
    return this.#items.length;
  }

  /** Shows the queue a chat's saved state or a new chat starts with. */
  replace(items: readonly QueuedTurn[]): void {
    this.#items = items;
    this.#render();
  }

  /** Adds or moves a request to its 1-based `position`, or to the end. */
  add(item: QueuedTurn, position?: number): void {
    this.replace(placeQueued(this.#items, item, position));
  }

  remove(id: string): void {
    const items = withoutQueued(this.#items, id);
    if (items !== this.#items) this.replace(items);
  }

  #render(): void {
    const doc = this.#doc;
    updateElement(this.root, { hidden: this.#items.length === 0 });
    if (this.#items.length === 0) return setChildren(this.root, []);

    const rows = this.#items.map((item, index) =>
      createElement(doc, 'div', {
        className: QUEUE_CLASS.row,
        title: item.text,
        children: [
          createElement(doc, 'span', { className: QUEUE_CLASS.number, text: String(index + 1) }),
          createElement(doc, 'span', { className: QUEUE_CLASS.text, text: item.text }),
        ],
      }),
    );
    setChildren(this.root, [
      createElement(doc, 'div', { className: QUEUE_CLASS.head, text: QUEUE_TEXT.head(this.#items.length) }),
      ...rows,
    ]);
  }
}
