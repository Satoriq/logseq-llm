import { createButton } from '../../shared/dom/buttons.ts';
import { Component } from '../../shared/dom/component.ts';
import { setChildren, updateElement, createElement } from '../../shared/dom/element.ts';
import type { ShareState } from '../../contracts/plugin-contracts.ts';
import { SHARE_CLASS, SHARE_TEXT } from './share-question-constants.ts';

export type ShareQuestionOptions = {
  doc: Document;
  /** The question opened or closed: Send is held while it's open. */
  onChange: () => void;
  /** Your answer was saved. */
  onAnswered: () => void;
};

/** Saves your answer; throws when it couldn't, so you can answer again. */
export type ShareAnswer = (share: boolean) => Promise<void>;

/**
 * Asks before a model sees messages it wasn't part of. The Bridge keeps them from the model until
 * you say yes, so the question holds Send until it's answered.
 */
export class ShareQuestion extends Component {
  readonly #options: ShareQuestionOptions;
  #isOpen = false;

  constructor(options: ShareQuestionOptions) {
    super(createElement(options.doc, 'div', { className: SHARE_CLASS.root, hidden: true }));
    this.#options = options;
  }

  get isOpen(): boolean {
    return this.#isOpen;
  }

  /** Asks whether `name`, the model just picked, may see the earlier messages `state` counts. */
  ask(name: string, state: ShareState, answer: ShareAnswer): void {
    const { doc } = this.#options;
    const text = createElement(doc, 'div', { className: SHARE_CLASS.text, text: SHARE_TEXT.question(name, state) });

    const reply = async (share: boolean): Promise<void> => {
      for (const button of buttons) button.disabled = true;

      try {
        await answer(share);
        this.close();
        this.#options.onAnswered();
      } catch (error) {
        updateElement(text, { text: SHARE_TEXT.saveFailed((error as Error).message) });
        for (const button of buttons) button.disabled = false;
      }
    };

    const buttons = [
      createButton(doc, {
        className: SHARE_CLASS.no,
        label: SHARE_TEXT.no,
        title: SHARE_TEXT.noTitle(name),
        signal: this.signal,
        onClick: () => void reply(false),
      }),
      createButton(doc, {
        className: SHARE_CLASS.yes,
        label: SHARE_TEXT.yes,
        title: SHARE_TEXT.yesTitle(name),
        signal: this.signal,
        onClick: () => void reply(true),
      }),
    ];
    setChildren(this.root, [text, createElement(doc, 'div', { className: SHARE_CLASS.actions, children: buttons })]);
    this.#setOpen(true);
  }

  close(): void {
    setChildren(this.root, []);
    this.#setOpen(false);
  }

  #setOpen(isOpen: boolean): void {
    updateElement(this.root, { hidden: !isOpen });
    this.#isOpen = isOpen;
    this.#options.onChange();
  }
}
