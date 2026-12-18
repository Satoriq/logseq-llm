import { STATE_CLASS } from '../../shared/dom/state-classes.ts';
import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';
import { MAX_USER_INSTRUCTION_CHARS } from '../../../../core/src/prompts/user-instructions.ts';
import type { EditorPort, InstructionsState } from '../../contracts/plugin-contracts.ts';
import { createButton } from '../../shared/dom/buttons.ts';
import { setChildren, updateElement, createElement } from '../../shared/dom/element.ts';
import { BridgeError } from '../../transport/bridge-client/index.ts';
import type { BridgeClient } from '../../transport/bridge-client/index.ts';
import { EditorStatus, isSaveShortcut } from './editor-status.ts';
import {
  INSTRUCTIONS_CLASS,
  INSTRUCTIONS_STATUS_TEXT,
  INSTRUCTIONS_TEXT,
  NOT_SAVED_PREFIX,
} from './instructions-editor-constants.ts';
import { PANEL_CLASS } from './panel-shell-constants.ts';
import { RulesEditor } from './rules-editor.ts';

const INSTRUCTIONS_ROWS = 12;

export type InstructionsEditorOptions = {
  doc: Document;
  bridge: BridgeClient | null;
  editor: EditorPort;
  onClosed: () => void;
};

/** The Global prompt page, in place of the chats while it's open. */
export class InstructionsEditor {
  readonly root: HTMLElement;
  readonly #options: InstructionsEditorOptions;
  readonly #memory: HTMLElement;
  readonly #text: HTMLTextAreaElement;
  readonly #count: HTMLElement;
  readonly #status: EditorStatus;
  readonly #save: HTMLButtonElement;
  readonly #rules: RulesEditor;
  readonly #listeners = new AbortController();
  #saved = '';
  #maxChars = MAX_USER_INSTRUCTION_CHARS;
  #isLoaded = false;
  /** You were told once that closing throws your changes away. */
  #hasWarned = false;

  constructor(options: InstructionsEditorOptions) {
    const { doc, bridge } = options;
    this.#options = options;
    this.#memory = createElement(doc, 'div', { className: INSTRUCTIONS_CLASS.help, hidden: true });
    this.#text = this.#createText();
    this.#count = createElement(doc, 'span', { className: STATE_CLASS.hint });
    this.#status = new EditorStatus(doc);
    this.#save = createButton(doc, {
      className: INSTRUCTIONS_CLASS.save,
      label: INSTRUCTIONS_TEXT.save,
      title: INSTRUCTIONS_TEXT.saveTitle,
      onClick: () => void this.#store(),
      signal: this.#listeners.signal,
    });
    this.#rules = new RulesEditor({
      doc,
      bridge,
      signal: this.#listeners.signal,
      onEdit: () => {
        this.#hasWarned = false;
      },
      onClose: () => this.close(),
    });
    this.root = createElement(doc, 'div', {
      className: INSTRUCTIONS_CLASS.root,
      children: [
        this.#head(),
        createElement(doc, 'div', { className: INSTRUCTIONS_CLASS.help, text: INSTRUCTIONS_TEXT.help }),
        this.#memory,
        this.#text,
        createElement(doc, 'div', { className: INSTRUCTIONS_CLASS.count, children: [this.#count] }),
        this.#actions(),
        this.#rules.root,
      ],
    });
    this.#status.show(INSTRUCTIONS_STATUS_TEXT.loading);
    this.#refresh();
  }

  async load(): Promise<void> {
    const { bridge } = this.#options;

    if (!bridge) {
      this.#status.show(INSTRUCTIONS_STATUS_TEXT.bridgeMissing, 'bad');
      return;
    }

    try {
      this.#show(await bridge.instructions());
      this.#text.focus();
    } catch (error) {
      const isOutdated = error instanceof BridgeError && error.status === HTTP_STATUS.notFound;
      const failure = INSTRUCTIONS_STATUS_TEXT.loadFailed((error as Error).message);
      this.#status.show(isOutdated ? INSTRUCTIONS_STATUS_TEXT.bridgeOutdated : failure, 'bad');
    }
  }

  /** Closes the page; with unsaved changes, only when asked twice. */
  close(): void {
    const isDirty = this.#text.value.trim() !== this.#saved || this.#rules.isDirty;

    if (this.#isLoaded && isDirty && !this.#hasWarned) {
      this.#hasWarned = true;
      this.#status.show(INSTRUCTIONS_STATUS_TEXT.discardWarning, 'bad');
      return;
    }

    this.destroy();
    this.root.remove();
    this.#options.onClosed();
  }

  destroy(): void {
    this.#listeners.abort();
  }

  showRules(): void {
    this.#rules.reveal();
  }

  #show(state: InstructionsState): void {
    this.#saved = state.text;
    this.#maxChars = state.maxChars;
    this.#text.value = state.text;
    this.#text.disabled = false;
    this.#rules.load(state);
    if (state.memoryPage) this.#showMemory(state.memoryPage);

    this.#isLoaded = true;
    const { updatedAt } = state;
    this.#status.show(
      updatedAt
        ? INSTRUCTIONS_STATUS_TEXT.lastSaved(new Date(updatedAt).toLocaleString())
        : INSTRUCTIONS_STATUS_TEXT.none,
    );
    this.#refresh();
  }

  #showMemory(page: string): void {
    const { doc, editor } = this.#options;
    setChildren(this.#memory, [
      createElement(doc, 'span', { text: INSTRUCTIONS_TEXT.memory(page) }),
      createButton(doc, {
        className: PANEL_CLASS.linkButton,
        label: INSTRUCTIONS_TEXT.openMemory,
        title: INSTRUCTIONS_TEXT.openMemoryTitle(page),
        onClick: () => editor.openPage(page),
        signal: this.#listeners.signal,
      }),
    ]);
    updateElement(this.#memory, { hidden: false });
  }

  #refresh(): void {
    const instructions = this.#text.value.trim();
    const isTooLong = instructions.length > this.#maxChars;
    updateElement(this.#count, { text: INSTRUCTIONS_TEXT.count(instructions.length, this.#maxChars) });
    this.#count.classList.toggle(INSTRUCTIONS_CLASS.overLimit, isTooLong);
    this.#save.disabled = !this.#isLoaded || isTooLong || instructions === this.#saved;
  }

  async #store(): Promise<void> {
    const { bridge } = this.#options;
    if (!bridge || this.#save.disabled) return;

    this.#save.disabled = true;
    this.#status.show(INSTRUCTIONS_STATUS_TEXT.saving);

    try {
      const { text } = await bridge.saveInstructions(this.#text.value);
      this.#saved = text;
      this.#text.value = text;
      this.#hasWarned = false;
      this.#status.show(text === '' ? INSTRUCTIONS_STATUS_TEXT.cleared : INSTRUCTIONS_STATUS_TEXT.saved, 'good');
    } catch (error) {
      this.#status.show(INSTRUCTIONS_STATUS_TEXT.saveFailed((error as Error).message), 'bad');
    }

    this.#refresh();
  }

  #createText(): HTMLTextAreaElement {
    const text = createElement(this.#options.doc, 'textarea', { className: INSTRUCTIONS_CLASS.text });
    text.rows = INSTRUCTIONS_ROWS;
    text.spellcheck = true;
    text.placeholder = INSTRUCTIONS_TEXT.placeholder;
    text.disabled = true;
    text.addEventListener(
      'input',
      () => {
        this.#hasWarned = false;
        if (this.#status.root.textContent?.startsWith(NOT_SAVED_PREFIX)) this.#status.clear();

        this.#refresh();
      },
      { signal: this.#listeners.signal },
    );
    text.addEventListener(
      'keydown',
      (event) => {
        if (isSaveShortcut(event) || ((event.metaKey || event.ctrlKey) && event.key === 'Enter')) {
          event.preventDefault();
          void this.#store();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          this.close();
        }
      },
      { signal: this.#listeners.signal },
    );
    return text;
  }

  #head(): HTMLElement {
    const { doc } = this.#options;
    return createElement(doc, 'div', {
      className: INSTRUCTIONS_CLASS.head,
      children: [
        createElement(doc, 'strong', { text: INSTRUCTIONS_TEXT.title }),
        createElement(doc, 'span', { className: STATE_CLASS.hint, text: INSTRUCTIONS_TEXT.scope }),
        createButton(doc, {
          className: INSTRUCTIONS_CLASS.back,
          label: INSTRUCTIONS_TEXT.back,
          title: INSTRUCTIONS_TEXT.backTitle,
          onClick: () => this.close(),
          signal: this.#listeners.signal,
        }),
      ],
    });
  }

  #actions(): HTMLElement {
    const { doc } = this.#options;
    const close = createButton(doc, {
      className: INSTRUCTIONS_CLASS.close,
      label: INSTRUCTIONS_TEXT.close,
      title: INSTRUCTIONS_TEXT.closeTitle,
      onClick: () => this.close(),
      signal: this.#listeners.signal,
    });
    return createElement(doc, 'div', {
      className: INSTRUCTIONS_CLASS.actions,
      children: [this.#status.root, close, this.#save],
    });
  }
}
