import { createButton } from '../../shared/dom/buttons.ts';
import { Component } from '../../shared/dom/component.ts';
import { setChildren, updateElement, createElement, DOM_ATTRIBUTE } from '../../shared/dom/element.ts';
import { listen } from '../../shared/dom/events.ts';
import { NATIVE_MODELS_HEADING_KEY } from '../plugin-settings-schema/index.ts';
import { alwaysShown, watchSettingsSection } from '../settings-section/index.ts';
import {
  localModelBoxId,
  NATIVE_MODEL_CLASS,
  NATIVE_MODEL_TEXT,
  NOTE_SEARCH_STEPS,
} from './native-model-settings-constants.ts';
import { formatBytes, localModelView, noteSearchButtonLabel, noteSearchStepClassName } from './native-model-status.ts';
import type { LocalModelActions } from './native-model-status.ts';
import type { LocalModelInfo, LocalModelState, NativeModelSettingsOptions, NativeModelTaskStatus } from './types.ts';

export type {
  LocalModelInfo,
  LocalModelState,
  NativeModelPhase,
  NativeModelSettingsOptions,
  NativeModelState,
  NativeModelStatus,
  NativeModelTaskStatus,
} from './types.ts';
export { formatBytes } from './native-model-status.ts';

/*
 * Download progress arrives many times a second. Each update changes only what differs, and status text goes
 * into one Text node that stays mounted: replacing child nodes would make Logseq's settings page repaint the card.
 */

function createLiveStatus(doc: Document, tag: 'div' | 'span', className: string): { element: HTMLElement; text: Text } {
  const text = doc.createTextNode('');
  const element = createElement(doc, tag, {
    className,
    attributes: { [DOM_ATTRIBUTE.role]: 'status', [DOM_ATTRIBUTE.ariaLive]: 'polite' },
    children: [text],
  });
  return { element, text };
}

function setText(target: Text, text: string): void {
  const node = target;
  if (node.data !== text) node.data = text;
}

type NoteSearchCardOptions = { build: () => Promise<void>; reinstall: () => Promise<void>; signal: AbortSignal };

/** The note-search (RAG) index: its build steps, live status, and Build/Reinstall buttons. */
class NoteSearchCard {
  readonly root: HTMLElement;
  readonly #steps: readonly HTMLSpanElement[];
  readonly #status: HTMLElement;
  readonly #statusText: Text;
  readonly #build: HTMLButtonElement;
  readonly #reinstall: HTMLButtonElement;
  #previous: NativeModelTaskStatus | null = null;

  constructor(doc: Document, options: NoteSearchCardOptions) {
    this.#steps = NOTE_SEARCH_STEPS.map((step, index) =>
      createElement(doc, 'span', { className: NATIVE_MODEL_CLASS.step, text: NATIVE_MODEL_TEXT.step(index + 1, step) }),
    );
    ({ element: this.#status, text: this.#statusText } = createLiveStatus(doc, 'div', NATIVE_MODEL_CLASS.status));
    this.#build = createButton(doc, {
      className: NATIVE_MODEL_CLASS.primaryButton,
      label: NATIVE_MODEL_TEXT.build,
      signal: options.signal,
      onClick: () => void options.build(),
    });
    this.#reinstall = createButton(doc, {
      className: NATIVE_MODEL_CLASS.button,
      label: NATIVE_MODEL_TEXT.reinstall,
      title: NATIVE_MODEL_TEXT.reinstallTitle,
      signal: options.signal,
      onClick: () => void options.reinstall(),
    });
    this.root = createElement(doc, 'section', {
      className: NATIVE_MODEL_CLASS.card,
      children: [
        createElement(doc, 'div', { className: NATIVE_MODEL_CLASS.title, text: NATIVE_MODEL_TEXT.noteSearchTitle }),
        createElement(doc, 'p', { className: NATIVE_MODEL_CLASS.about, text: NATIVE_MODEL_TEXT.noteSearchAbout }),
        createElement(doc, 'div', { className: NATIVE_MODEL_CLASS.steps, children: this.#steps }),
        this.#status,
        createElement(doc, 'div', { className: NATIVE_MODEL_CLASS.actions, children: [this.#build, this.#reinstall] }),
      ],
    });
  }

  render(task: NativeModelTaskStatus): void {
    const previous = this.#previous;
    this.#previous = task;
    setText(this.#statusText, task.detail);
    if (previous?.state !== task.state) this.#status.dataset.state = task.state;
    if (previous?.state !== task.state || previous.phase !== task.phase) this.#renderSteps(task);

    const label = noteSearchButtonLabel(task);
    if (this.#build.textContent !== label) updateElement(this.#build, { text: label });

    const isWorking = task.state === 'working';
    if (this.#build.disabled !== isWorking) this.#build.disabled = isWorking;
    if (this.#reinstall.disabled !== isWorking) this.#reinstall.disabled = isWorking;
  }

  #renderSteps(task: NativeModelTaskStatus): void {
    NOTE_SEARCH_STEPS.forEach((step, index) => {
      const element = this.#steps[index];
      if (element) updateElement(element, { className: noteSearchStepClassName(task, step) });
    });
  }
}

type LocalModelButtons = Readonly<Record<Exclude<LocalModelActions, 'none'>, readonly HTMLButtonElement[]>>;

type LocalModelRowOptions = {
  model: LocalModelInfo;
  settings: NativeModelSettingsOptions;
  signal: AbortSignal;
};

/**
 * One chat model: ticking downloads it (each file checked against its pinned SHA-256); unticking asks first,
 * because deleting means downloading again later.
 */
class LocalModelRow {
  readonly root: HTMLElement;
  readonly #model: LocalModelInfo;
  readonly #box: HTMLInputElement;
  readonly #status: HTMLElement;
  readonly #statusText: Text;
  readonly #actions: HTMLElement;
  readonly #buttons: LocalModelButtons;
  #shownActions: LocalModelActions | null = null;
  #current: LocalModelState = { state: 'missing' };
  #isConfirming = false;

  constructor(doc: Document, options: LocalModelRowOptions) {
    const { model, settings, signal } = options;
    this.#model = model;
    const boxId = localModelBoxId(model.id);
    this.#box = createElement(doc, 'input', {
      className: NATIVE_MODEL_CLASS.modelBox,
      id: boxId,
      attributes: { [DOM_ATTRIBUTE.type]: 'checkbox' },
    });
    listen({ target: this.#box, type: 'change', listener: () => this.#handleToggle(settings), signal });
    ({ element: this.#status, text: this.#statusText } = createLiveStatus(doc, 'span', NATIVE_MODEL_CLASS.modelStatus));
    this.#actions = createElement(doc, 'span', { className: NATIVE_MODEL_CLASS.modelActions });
    this.#buttons = this.#createButtons(doc, options);
    this.root = createElement(doc, 'div', {
      className: NATIVE_MODEL_CLASS.model,
      children: [
        this.#box,
        createElement(doc, 'label', {
          className: NATIVE_MODEL_CLASS.modelName,
          text: model.label,
          attributes: { [DOM_ATTRIBUTE.htmlFor]: boxId },
        }),
        createElement(doc, 'span', {
          className: NATIVE_MODEL_CLASS.modelMeta,
          text: NATIVE_MODEL_TEXT.meta(formatBytes(model.bytes), model.note),
        }),
        this.#status,
        this.#actions,
      ],
    });
  }

  get modelId(): string {
    return this.#model.id;
  }

  paint(current: LocalModelState): void {
    this.#current = current;
    const view = localModelView(this.#model, current, this.#isConfirming);
    this.#box.checked = view.isChecked;
    this.#box.disabled = view.isDisabled;
    this.#status.dataset.state = current.state;
    setText(this.#statusText, view.status);
    if (this.#shownActions === view.actions) return;

    this.#shownActions = view.actions;
    setChildren(this.#actions, view.actions === 'none' ? [] : this.#buttons[view.actions]);
  }

  #createButtons(doc: Document, options: LocalModelRowOptions): LocalModelButtons {
    const { model, settings, signal } = options;
    const button = (label: string, className: string, onClick: () => void): HTMLButtonElement =>
      createButton(doc, { className, label, signal, onClick });
    return {
      cancel: [button(NATIVE_MODEL_TEXT.cancel, NATIVE_MODEL_CLASS.button, () => settings.cancel(model.id))],
      confirmDelete: [
        button(NATIVE_MODEL_TEXT.deleteFiles(formatBytes(model.bytes)), NATIVE_MODEL_CLASS.deleteButton, () => {
          this.#isConfirming = false;
          settings.remove(model.id);
        }),
        button(NATIVE_MODEL_TEXT.keep, NATIVE_MODEL_CLASS.button, () => {
          this.#isConfirming = false;
          this.paint(this.#current);
        }),
      ],
    };
  }

  #handleToggle(settings: NativeModelSettingsOptions): void {
    if (this.#box.checked) {
      settings.install(this.#model.id);
      return;
    }

    this.#isConfirming = true;
    this.paint(this.#current);
  }
}

/** The browser-local models under their settings heading: the chat-model checklist and the note-search card. */
export class NativeModelSettings extends Component {
  readonly #unsubscribe: readonly (() => void)[];

  constructor(doc: Document, options: NativeModelSettingsOptions) {
    super(createElement(doc, 'div', { className: NATIVE_MODEL_CLASS.section }));
    const createRow = (model: LocalModelInfo): LocalModelRow =>
      new LocalModelRow(doc, { model, settings: options, signal: this.signal });
    const chatRows = options.models.map(createRow);
    const speechRows = (options.speechModels ?? []).map(createRow);
    const rows = [...chatRows, ...speechRows];
    const noteSearch = new NoteSearchCard(doc, {
      build: options.buildRag,
      reinstall: options.reinstallRag,
      signal: this.signal,
    });
    const checklist = createElement(doc, 'section', {
      className: NATIVE_MODEL_CLASS.checklist,
      children: [
        createElement(doc, 'div', { className: NATIVE_MODEL_CLASS.title, text: NATIVE_MODEL_TEXT.checklistTitle }),
        createElement(doc, 'div', { className: NATIVE_MODEL_CLASS.hint, text: NATIVE_MODEL_TEXT.checklistHint }),
        ...chatRows.map((row) => row.root),
      ],
    });
    const speechList = createElement(doc, 'section', {
      className: NATIVE_MODEL_CLASS.checklist,
      children: [
        createElement(doc, 'div', { className: NATIVE_MODEL_CLASS.title, text: NATIVE_MODEL_TEXT.speechTitle }),
        createElement(doc, 'div', { className: NATIVE_MODEL_CLASS.hint, text: NATIVE_MODEL_TEXT.speechHint }),
        ...speechRows.map((row) => row.root),
      ],
    });
    // A panel without voice input has no speech rows, and then no section at all.
    this.root.append(checklist, ...(speechRows.length > 0 ? [speechList] : []), noteSearch.root);
    this.#unsubscribe = [
      options.subscribeModels((states) => {
        for (const row of rows) row.paint(states.get(row.modelId) ?? { state: 'missing' });
      }),
      options.subscribe((status) => noteSearch.render(status.rag)),
    ];
  }

  override destroy(): void {
    for (const unsubscribe of this.#unsubscribe) unsubscribe();
    super.destroy();
  }
}

/** Mounts the browser-local models below their Logseq settings heading. */
export function watchNativeModelSettings(doc: Document, options: NativeModelSettingsOptions): () => void {
  const section = watchSettingsSection({
    doc,
    headingKey: NATIVE_MODELS_HEADING_KEY,
    identity: alwaysShown,
    create: () => new NativeModelSettings(doc, options),
  });
  return () => section.stop();
}
