import { errorMessage } from '../../../../core/src/shared/errors.ts';
import type { PrivacyLevel } from '../../contracts/plugin-contracts.ts';
import type { PluginPrivacySnapshot, PluginPrivacySnapshotUpdater } from '../../engine/privacy-store/index.ts';
import { createButton } from '../../shared/dom/buttons.ts';
import { classNames } from '../../shared/dom/class-names.ts';
import { Component } from '../../shared/dom/component.ts';
import { setChildren, updateElement, createElement, DOM_ATTRIBUTE } from '../../shared/dom/element.ts';
import { listen } from '../../shared/dom/events.ts';
import { icon } from '../../shared/icon-library/index.ts';
import { PRIVACY_KEY, PRIVACY_LEVELS, privateIsOff } from '../plugin-settings-schema/index.ts';
import { watchSettingsSection } from '../settings-section/index.ts';
import type { SettingsSection } from '../settings-section/index.ts';
import { PRIVACY_CARD_CLASS, PRIVACY_CARD_LIMIT, PRIVACY_CARD_TEXT } from './native-privacy-settings-constants.ts';
import {
  addBannedWord,
  addRule,
  removeBannedWord,
  removeRule,
  replaceStaticRules,
  ruleLines,
} from './privacy-policy-edits.ts';

export type NativePrivacySettingsOptions = {
  activeGraph: () => Promise<string | null>;
  loadPolicy: (graph: string) => Promise<PluginPrivacySnapshot>;
  updatePolicy: (graph: string, update: PluginPrivacySnapshotUpdater) => Promise<PluginPrivacySnapshot>;
};

type PillListOptions = {
  className: string;
  placeholder: string;
  label: string;
  /** Called with the typed text on Enter; resolves true when it was saved and the field can be cleared. */
  submit: (text: string) => Promise<boolean> | null;
};

/** A row of removable pills followed by a text field that adds one on Enter. */
class PillList {
  readonly root: HTMLDivElement;
  readonly input: HTMLInputElement;
  readonly #doc: Document;
  readonly #signal: AbortSignal;

  constructor(doc: Document, options: PillListOptions & { signal: AbortSignal }) {
    this.#doc = doc;
    this.#signal = options.signal;
    this.input = createElement(doc, 'input', {
      className: PRIVACY_CARD_CLASS.pillInput,
      attributes: {
        [DOM_ATTRIBUTE.placeholder]: options.placeholder,
        [DOM_ATTRIBUTE.ariaLabel]: options.label,
        [DOM_ATTRIBUTE.spellcheck]: String(false),
      },
    });
    this.root = createElement(doc, 'div', { className: options.className, children: [this.input] });
    listen({ target: this.root, type: 'click', listener: () => this.input.focus(), signal: this.#signal });

    const submitOnEnter = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' || event.isComposing) return;

      const saved = options.submit(this.input.value);
      if (!saved) return;

      event.preventDefault();
      void saved.then((isSaved) => {
        if (isSaved) this.input.value = '';
      });
    };

    listen({ target: this.input, type: 'keydown', listener: submitOnEnter as EventListener, signal: this.#signal });
  }

  /** Replaces the pills; the text field stays, so typing is never interrupted. */
  show(values: readonly string[], remove: (value: string) => void): void {
    for (const pill of this.root.querySelectorAll(`.${PRIVACY_CARD_CLASS.pill}`)) pill.remove();
    for (const value of values) this.input.before(this.#createPill(value, () => remove(value)));
  }

  #createPill(text: string, remove: () => void): HTMLSpanElement {
    const removeButton = createButton(this.#doc, {
      className: PRIVACY_CARD_CLASS.pillRemove,
      title: PRIVACY_CARD_TEXT.removePill(text),
      icon: icon(this.#doc, 'close', PRIVACY_CARD_LIMIT.pillIconPx),
      stopsPropagation: true,
      signal: this.#signal,
      onClick: remove,
    });
    return createElement(this.#doc, 'span', { className: PRIVACY_CARD_CLASS.pill, text, children: [removeButton] });
  }
}

/**
 * The graph's privacy policy on Logseq's settings page: rules per privacy level, banned words, and the static
 * deny/allow lists. Edits go to this plugin's storage for this one graph, never to the notes.
 */
export class NativePrivacySettings extends Component {
  readonly #doc: Document;
  readonly #graph: string;
  readonly #options: NativePrivacySettingsOptions;
  readonly #level: HTMLSelectElement;
  readonly #levelHint: HTMLDivElement;
  readonly #rules: PillList;
  readonly #privateNotice: HTMLDivElement;
  readonly #bannedWords: PillList;
  readonly #deny: HTMLTextAreaElement;
  readonly #allow: HTMLTextAreaElement;
  readonly #saveStatic: HTMLButtonElement;
  readonly #error: HTMLDivElement;
  #snapshot: PluginPrivacySnapshot | null = null;
  #selectedLevel: PrivacyLevel = 'local';
  #isSaving = false;

  constructor(doc: Document, graph: string, options: NativePrivacySettingsOptions) {
    super(createElement(doc, 'div', { className: PRIVACY_CARD_CLASS.card, dataset: { graph } }));
    this.#doc = doc;
    this.#graph = graph;
    this.#options = options;
    const { signal } = this;
    this.#level = createElement(doc, 'select', {
      className: PRIVACY_CARD_CLASS.level,
      attributes: { [DOM_ATTRIBUTE.ariaLabel]: PRIVACY_CARD_TEXT.levelLabel },
    });
    listen({ target: this.#level, type: 'change', listener: () => this.#selectLevel(), signal });
    this.#levelHint = createElement(doc, 'div', { className: PRIVACY_CARD_CLASS.hint });
    this.#rules = new PillList(doc, {
      className: PRIVACY_CARD_CLASS.pills,
      placeholder: PRIVACY_CARD_TEXT.rulePlaceholder,
      label: PRIVACY_CARD_TEXT.ruleLabel,
      submit: (text) => this.#saveIfLoaded(addRule(this.#selectedLevel, text)),
      signal,
    });
    this.#privateNotice = createElement(doc, 'div', { className: PRIVACY_CARD_CLASS.hint });
    this.#bannedWords = new PillList(doc, {
      className: PRIVACY_CARD_CLASS.advancedPills,
      placeholder: PRIVACY_CARD_TEXT.bannedPlaceholder,
      label: PRIVACY_CARD_TEXT.bannedLabel,
      submit: (text) => this.#addBannedWord(text),
      signal,
    });
    this.#deny = this.#createRulesField(PRIVACY_CARD_TEXT.denyPlaceholder, PRIVACY_CARD_TEXT.denyLabel);
    this.#allow = this.#createRulesField(PRIVACY_CARD_TEXT.allowPlaceholder, PRIVACY_CARD_TEXT.allowLabel);
    this.#saveStatic = createButton(doc, {
      className: PRIVACY_CARD_CLASS.button,
      label: PRIVACY_CARD_TEXT.saveStatic,
      signal,
      onClick: () => this.#saveStaticRules(),
    });
    this.#error = createElement(doc, 'div', {
      className: PRIVACY_CARD_CLASS.error,
      attributes: { [DOM_ATTRIBUTE.role]: 'alert' },
    });
    this.root.append(...this.#createLayout());
    this.#loadRules();
  }

  #createLayout(): HTMLElement[] {
    const doc = this.#doc;
    const banned = createElement(doc, 'div', {
      className: PRIVACY_CARD_CLASS.bannedSection,
      children: [
        createElement(doc, 'div', { className: PRIVACY_CARD_CLASS.title, text: PRIVACY_CARD_TEXT.bannedTitle }),
        createElement(doc, 'div', { className: PRIVACY_CARD_CLASS.hint, text: PRIVACY_CARD_TEXT.bannedHint }),
        this.#bannedWords.root,
      ],
    });
    const staticRules = createElement(doc, 'div', {
      className: PRIVACY_CARD_CLASS.section,
      children: [
        createElement(doc, 'div', { className: PRIVACY_CARD_CLASS.title, text: PRIVACY_CARD_TEXT.staticTitle }),
        createElement(doc, 'div', { className: PRIVACY_CARD_CLASS.hint, text: PRIVACY_CARD_TEXT.staticHint }),
        this.#deny,
        this.#allow,
        this.#saveStatic,
      ],
    });
    return [
      createElement(doc, 'div', { className: PRIVACY_CARD_CLASS.hint, text: PRIVACY_CARD_TEXT.storedFor(this.#graph) }),
      this.#level,
      this.#levelHint,
      this.#rules.root,
      this.#privateNotice,
      banned,
      staticRules,
      this.#error,
    ];
  }

  #createRulesField(placeholder: string, label: string): HTMLTextAreaElement {
    return createElement(this.#doc, 'textarea', {
      className: PRIVACY_CARD_CLASS.rules,
      attributes: {
        [DOM_ATTRIBUTE.rows]: PRIVACY_CARD_LIMIT.ruleRows,
        [DOM_ATTRIBUTE.placeholder]: placeholder,
        [DOM_ATTRIBUTE.ariaLabel]: label,
      },
    });
  }

  #loadRules(): void {
    this.#options.loadPolicy(this.#graph).then(
      (snapshot) => {
        this.#snapshot = snapshot;
        this.#renderRules();
      },
      (error: unknown) => this.#showError(errorMessage(error, PRIVACY_CARD_TEXT.loadFailed)),
    );
  }

  #selectLevel(): void {
    this.#selectedLevel = PRIVACY_LEVELS.find((choice) => choice.id === this.#level.value)?.id ?? 'local';
    this.#showError('');
    this.#renderRules();
  }

  #addBannedWord(text: string): Promise<boolean> | null {
    const word = text.trim();
    if (word === '') return null;

    return this.#saveIfLoaded(addBannedWord(word));
  }

  /** Reads the fields now: once saving starts, the redraw puts the stored rules back into them. */
  #saveStaticRules(): void {
    void this.#saveRules(replaceStaticRules(ruleLines(this.#deny.value), ruleLines(this.#allow.value)));
  }

  /** Enter in a field does nothing until the policy has loaded. */
  #saveIfLoaded(update: PluginPrivacySnapshotUpdater): Promise<boolean> | null {
    return this.#snapshot ? this.#saveRules(update) : null;
  }

  async #saveRules(update: PluginPrivacySnapshotUpdater): Promise<boolean> {
    if (this.#isSaving || !this.#snapshot) return false;

    this.#isSaving = true;
    this.#renderRules();

    try {
      if ((await this.#options.activeGraph()) !== this.#graph) throw new Error(PRIVACY_CARD_TEXT.graphChanged);

      this.#snapshot = await this.#options.updatePolicy(this.#graph, update);
      this.#showError('');
      return true;
    } catch (error) {
      this.#showError(errorMessage(error, PRIVACY_CARD_TEXT.saveFailed));
      return false;
    } finally {
      this.#isSaving = false;
      this.#renderRules();
    }
  }

  #showError(text: string): void {
    if (!this.signal.aborted) updateElement(this.#error, { text });
  }

  #renderRules(): void {
    const snapshot = this.#snapshot;
    if (!snapshot || this.signal.aborted) return;

    const level = this.#selectedLevel;
    setChildren(
      this.#level,
      PRIVACY_LEVELS.map((choice) =>
        createElement(this.#doc, 'option', {
          text: PRIVACY_CARD_TEXT.levelOption(choice.label, snapshot.pills[choice.id].length),
          attributes: { [DOM_ATTRIBUTE.value]: choice.id },
        }),
      ),
    );
    this.#level.value = level;
    updateElement(this.#levelHint, { text: PRIVACY_LEVELS.find((choice) => choice.id === level)?.hint ?? '' });
    this.#rules.show(snapshot.pills[level], (rule) => void this.#saveRules(removeRule(level, rule)));
    this.#bannedWords.show(snapshot.bannedWords, (word) => void this.#saveRules(removeBannedWord(word)));
    this.#renderPrivateNotice(snapshot);
    this.#renderStaticRules(snapshot);

    for (const control of [this.#level, this.#rules.input, this.#bannedWords.input, this.#deny, this.#allow]) {
      const field = control;
      field.disabled = this.#isSaving;
    }

    this.#saveStatic.disabled = this.#isSaving;
  }

  #renderPrivateNotice(snapshot: PluginPrivacySnapshot): void {
    const isPrivateOpen = privateIsOff(snapshot.pills);
    updateElement(this.#privateNotice, {
      className: classNames(PRIVACY_CARD_CLASS.hint, {
        [PRIVACY_CARD_CLASS.warning]: isPrivateOpen,
      }),
      text: isPrivateOpen ? PRIVACY_CARD_TEXT.privateIsOpen : PRIVACY_CARD_TEXT.privateIsLocal,
    });
  }

  /** A field being edited keeps what the user typed. */
  #renderStaticRules(snapshot: PluginPrivacySnapshot): void {
    const fields: readonly [HTMLTextAreaElement, readonly string[]][] = [
      [this.#deny, snapshot.staticRules.deny],
      [this.#allow, snapshot.staticRules.allow],
    ];

    for (const [control, rules] of fields) {
      const field = control;
      if (this.#doc.activeElement !== field) field.value = rules.join('\n');
    }
  }
}

/** Mounts the active graph's privacy policy below the privacy heading; a graph change replaces it. */
export function watchNativePrivacy(doc: Document, options: NativePrivacySettingsOptions): SettingsSection {
  return watchSettingsSection({
    doc,
    headingKey: PRIVACY_KEY,
    identity: options.activeGraph,
    create: (graph) => new NativePrivacySettings(doc, graph, options),
  });
}
