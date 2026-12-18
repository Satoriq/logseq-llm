import { MAX_SYSTEM_RULES_CHARS } from '../../../../core/src/prompts/rule-overrides.ts';
import { scrollParent } from '../../chat/approval-cards/index.ts';
import type { InstructionsState } from '../../contracts/plugin-contracts.ts';
import { createButton } from '../../shared/dom/buttons.ts';
import { updateElement, createElement } from '../../shared/dom/element.ts';
import type { BridgeClient } from '../../transport/bridge-client/index.ts';
import { EditorStatus, isSaveShortcut } from './editor-status.ts';
import { INSTRUCTIONS_CLASS, INSTRUCTIONS_STATUS_TEXT, RULES_TEXT } from './instructions-editor-constants.ts';

const RULES_ROWS = 16;

export type RulesEditorOptions = {
  doc: Document;
  bridge: BridgeClient | null;
  signal: AbortSignal;
  onEdit: () => void;
  /** Esc was pressed. */
  onClose: () => void;
};

/** The system prompt that replaces the models' own, folded at the end of the Global prompt page. */
export class RulesEditor {
  readonly root: HTMLDetailsElement;
  readonly #options: RulesEditorOptions;
  readonly #heading: HTMLElement;
  readonly #text: HTMLTextAreaElement;
  readonly #status: EditorStatus;
  readonly #save: HTMLButtonElement;
  readonly #reset: HTMLButtonElement;
  #saved = '';
  #isEdited = false;
  #maxChars = MAX_SYSTEM_RULES_CHARS;
  #isLoaded = false;

  constructor(options: RulesEditorOptions) {
    const { doc } = options;
    this.#options = options;
    this.#heading = createElement(doc, 'summary', { text: RULES_TEXT.title });
    this.#text = this.#createText();
    this.#status = new EditorStatus(doc);
    this.#reset = createButton(doc, {
      className: INSTRUCTIONS_CLASS.resetRules,
      label: RULES_TEXT.reset,
      title: RULES_TEXT.resetTitle,
      onClick: () => void this.#store(null),
      signal: options.signal,
    });
    this.#save = createButton(doc, {
      className: INSTRUCTIONS_CLASS.saveRules,
      label: RULES_TEXT.save,
      title: RULES_TEXT.saveTitle,
      onClick: () => void this.#store(this.#text.value),
      signal: options.signal,
    });
    this.root = createElement(doc, 'details', {
      className: INSTRUCTIONS_CLASS.rules,
      children: [
        this.#heading,
        createElement(doc, 'div', { className: INSTRUCTIONS_CLASS.help, text: RULES_TEXT.help }),
        this.#text,
        createElement(doc, 'div', {
          className: INSTRUCTIONS_CLASS.actions,
          children: [this.#status.root, this.#reset, this.#save],
        }),
      ],
    });
    this.#refresh();
  }

  get isDirty(): boolean {
    return this.#text.value.trim() !== this.#saved;
  }

  load(state: InstructionsState): void {
    this.#isLoaded = true;
    this.#maxChars = state.maxRules;
    this.#show(state);
    this.#refresh();
  }

  /** Opens the rules and brings them into view. Only the editor scrolls, never Logseq's layout around the panel. */
  reveal(): void {
    this.root.open = true;
    const scroller = scrollParent(this.root);
    if (scroller) scroller.scrollTop += this.root.getBoundingClientRect().top - scroller.getBoundingClientRect().top;

    this.#text.focus({ preventScroll: true });
  }

  #show({ rules, rulesEdited }: Pick<InstructionsState, 'rules' | 'rulesEdited'>): void {
    this.#saved = rules;
    this.#isEdited = rulesEdited;
    this.#text.value = rules;
    updateElement(this.#heading, { text: rulesEdited ? RULES_TEXT.editedTitle : RULES_TEXT.title });
  }

  #refresh(): void {
    const rules = this.#text.value.trim();
    const isSavable = rules !== '' && rules.length <= this.#maxChars && this.isDirty;
    this.#save.disabled = !this.#isLoaded || !isSavable;
    this.#reset.disabled = !this.#isLoaded || !this.#isEdited;
  }

  /** Null goes back to the rules that came with this version. */
  async #store(rules: string | null): Promise<void> {
    const { bridge } = this.#options;
    if (!bridge) return;

    this.#save.disabled = true;
    this.#reset.disabled = true;
    this.#status.show(INSTRUCTIONS_STATUS_TEXT.saving);

    try {
      const stored = await bridge.saveRules(rules);
      this.#show(stored);
      this.#status.show(
        stored.rulesEdited ? INSTRUCTIONS_STATUS_TEXT.saved : INSTRUCTIONS_STATUS_TEXT.rulesReset,
        'good',
      );
    } catch (error) {
      this.#status.show(INSTRUCTIONS_STATUS_TEXT.saveFailed((error as Error).message), 'bad');
    }

    this.#refresh();
  }

  #createText(): HTMLTextAreaElement {
    const { doc, onClose, onEdit } = this.#options;
    const text = createElement(doc, 'textarea', { className: INSTRUCTIONS_CLASS.rulesText });
    text.rows = RULES_ROWS;
    text.spellcheck = false;
    text.addEventListener(
      'input',
      () => {
        onEdit();
        this.#status.clear();
        this.#refresh();
      },
      { signal: this.#options.signal },
    );
    text.addEventListener(
      'keydown',
      (event) => {
        if (isSaveShortcut(event)) {
          event.preventDefault();
          if (!this.#save.disabled) void this.#store(text.value);
        } else if (event.key === 'Escape') {
          event.preventDefault();
          onClose();
        }
      },
      { signal: this.#options.signal },
    );
    // Keep a trackpad/mouse-wheel gesture over the long rules editor inside it.
    // Without this, Logseq can consume the gesture at the panel level first.
    text.addEventListener('wheel', (event) => event.stopPropagation(), { signal: this.#options.signal });
    return text;
  }
}
