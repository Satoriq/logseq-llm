import { errorMessage } from '../../../../core/src/shared/errors.ts';
import type { ApiKeyStatus } from '../../contracts/plugin-contracts.ts';
import { createButton } from '../../shared/dom/buttons.ts';
import { classNames } from '../../shared/dom/class-names.ts';
import { Component } from '../../shared/dom/component.ts';
import { setChildren, updateElement, createElement, DOM_ATTRIBUTE } from '../../shared/dom/element.ts';
import { listen } from '../../shared/dom/events.ts';
import { STATE_CLASS } from '../../shared/dom/state-classes.ts';
import type { StatusTone } from '../../shared/dom/status-line.ts';
import { API_KEYS_KEY } from '../plugin-settings-schema/index.ts';
import { alwaysShown, watchSettingsSection } from '../settings-section/index.ts';
import { API_KEY_CLASS, API_KEY_INPUT, API_KEY_TEXT, OUTDATED_BRIDGE_ERROR } from './api-key-settings-constants.ts';

export type ApiKeySettingsOptions = {
  /** Null when no Bridge is configured. */
  list: (() => Promise<ApiKeyStatus[]>) | null;
  save: (provider: string, key: string) => Promise<ApiKeyStatus[]>;
  remove: (provider: string) => Promise<ApiKeyStatus[]>;
  openLink: (url: string) => void;
};

/** A Save or Remove sent to the Bridge, and what to say about it. */
type KeyChange = {
  send: () => Promise<ApiKeyStatus[]>;
  pending?: string;
  done: string;
  failure: string;
  /** Replaces `done` when the answer has something more to say. */
  notice?: (keys: readonly ApiKeyStatus[]) => string | undefined;
  onDone?: () => void;
};

/** Explains why the list of saved keys could not be read. */
export function apiKeyListFailure(error: unknown): string {
  const isOutdated = error instanceof Error && OUTDATED_BRIDGE_ERROR.test(error.message);
  return isOutdated ? API_KEY_TEXT.outdatedBridge : API_KEY_TEXT.offlineBridge;
}

function keyStateText({ set, unencrypted }: ApiKeyStatus): string {
  if (!set) return API_KEY_TEXT.notSet;

  return unencrypted ? API_KEY_TEXT.savedUnencrypted : API_KEY_TEXT.saved;
}

/**
 * API keys on Logseq's settings page, under the "API keys" heading. A key is typed into a password
 * field and sent once to the Bridge, which puts it in the system's password store. It is never a Logseq
 * setting, never shown again, and the field is cleared after saving.
 */
export class ApiKeyCard extends Component {
  readonly #doc: Document;
  readonly #options: ApiKeySettingsOptions;
  readonly #rows: HTMLDivElement;
  readonly #status: HTMLDivElement;
  /** The rows are rebuilt after every change; their listeners go with them. */
  #rowsLifecycle = new AbortController();
  #isBusy = false;

  constructor(doc: Document, options: ApiKeySettingsOptions) {
    const rows = createElement(doc, 'div', { className: API_KEY_CLASS.rows });
    const status = createElement(doc, 'div', {
      className: API_KEY_CLASS.status,
      attributes: { [DOM_ATTRIBUTE.role]: 'status', [DOM_ATTRIBUTE.ariaLive]: 'polite' },
    });
    super(createElement(doc, 'section', { className: API_KEY_CLASS.card, children: [rows, status] }));
    this.#doc = doc;
    this.#options = options;
    this.#rows = rows;
    this.#status = status;
    this.#loadKeys();
  }

  override destroy(): void {
    this.#rowsLifecycle.abort();
    super.destroy();
  }

  #loadKeys(): void {
    const { list } = this.#options;

    if (!list) {
      this.#setStatus(API_KEY_TEXT.noBridge, 'bad');
      return;
    }

    this.#setStatus(API_KEY_TEXT.checking);
    list().then(
      (keys) => {
        this.#renderRows(keys);
        this.#setStatus('');
      },
      (error: unknown) => this.#setStatus(apiKeyListFailure(error), 'bad'),
    );
  }

  #setStatus(text: string, tone: StatusTone = 'neutral'): void {
    if (this.signal.aborted) return;

    updateElement(this.#status, {
      text,
      className: classNames(API_KEY_CLASS.status, { [STATE_CLASS.bad]: tone === 'bad' }),
    });
  }

  #renderRows(keys: readonly ApiKeyStatus[]): void {
    if (this.signal.aborted) return;

    this.#rowsLifecycle.abort();
    this.#rowsLifecycle = new AbortController();
    const { signal } = this.#rowsLifecycle;
    setChildren(
      this.#rows,
      keys.map((provider) => this.#createRow(provider, signal)),
    );
  }

  #createRow(provider: ApiKeyStatus, signal: AbortSignal): HTMLDivElement {
    const name = createElement(this.#doc, 'div', {
      className: API_KEY_CLASS.name,
      children: [
        createElement(this.#doc, 'span', { className: API_KEY_CLASS.label, text: provider.label }),
        createElement(this.#doc, 'span', {
          className: classNames(API_KEY_CLASS.state, { [API_KEY_CLASS.stateSaved]: provider.set }),
          text: keyStateText(provider),
          title: provider.unencrypted ? API_KEY_TEXT.unencryptedHint : '',
        }),
      ],
    });
    const input = this.#createKeyInput(provider, signal);
    const save = createButton(this.#doc, {
      className: API_KEY_CLASS.saveButton,
      label: API_KEY_TEXT.save,
      signal,
      onClick: () => this.#saveKey(provider, input),
    });
    const getKey = createButton(this.#doc, {
      className: API_KEY_CLASS.linkButton,
      label: API_KEY_TEXT.getKey,
      title: provider.keysPage,
      signal,
      onClick: () => this.#options.openLink(provider.keysPage),
    });
    const controls = createElement(this.#doc, 'div', {
      className: API_KEY_CLASS.controls,
      children: [input, save, this.#createRemoveButton(provider, signal), getKey],
    });
    return createElement(this.#doc, 'div', { className: API_KEY_CLASS.row, children: [name, controls] });
  }

  #createKeyInput(provider: ApiKeyStatus, signal: AbortSignal): HTMLInputElement {
    const input = createElement(this.#doc, 'input', {
      className: API_KEY_CLASS.input,
      attributes: {
        [DOM_ATTRIBUTE.type]: API_KEY_INPUT.type,
        [DOM_ATTRIBUTE.autocomplete]: API_KEY_INPUT.autocomplete,
        [DOM_ATTRIBUTE.spellcheck]: String(false),
        [DOM_ATTRIBUTE.placeholder]: provider.set ? API_KEY_TEXT.replacePlaceholder : API_KEY_TEXT.newPlaceholder,
        [DOM_ATTRIBUTE.ariaLabel]: API_KEY_TEXT.inputLabel(provider.label),
      },
    });

    const saveOnEnter = (event: KeyboardEvent): void => {
      if (event.key !== 'Enter' || event.isComposing) return;

      event.preventDefault();
      this.#saveKey(provider, input);
    };

    listen({ target: input, type: 'keydown', listener: saveOnEnter as EventListener, signal });
    return input;
  }

  /** Every row has a Remove slot so the fields line up; without a key it is an inert placeholder. */
  #createRemoveButton(provider: ApiKeyStatus, signal: AbortSignal): HTMLButtonElement {
    if (!provider.set) {
      return createElement(this.#doc, 'button', {
        className: API_KEY_CLASS.removePlaceholder,
        text: API_KEY_TEXT.remove,
        tabIndex: -1,
        attributes: {
          [DOM_ATTRIBUTE.type]: 'button',
          [DOM_ATTRIBUTE.disabled]: true,
          [DOM_ATTRIBUTE.ariaHidden]: 'true',
        },
      });
    }

    return createButton(this.#doc, {
      className: API_KEY_CLASS.removeButton,
      label: API_KEY_TEXT.remove,
      title: API_KEY_TEXT.removeTitle(provider.label),
      signal,
      onClick: () =>
        this.#submitChange({
          send: async () => this.#options.remove(provider.id),
          done: API_KEY_TEXT.removedNotice(provider.label),
          failure: API_KEY_TEXT.removeFailed,
        }),
    });
  }

  #saveKey(provider: ApiKeyStatus, input: HTMLInputElement): void {
    const key = input.value.trim();
    if (key === '') return;

    const field = input;
    this.#submitChange({
      send: async () => this.#options.save(provider.id, key),
      pending: API_KEY_TEXT.saving(provider.label),
      done: API_KEY_TEXT.savedNotice(provider.label),
      failure: API_KEY_TEXT.saveFailed,
      notice: (keys) =>
        keys.find(({ id }) => id === provider.id)?.unencrypted
          ? `${API_KEY_TEXT.savedNotice(provider.label)} ${API_KEY_TEXT.unencryptedHint}`
          : undefined,
      onDone: () => {
        field.value = '';
      },
    });
  }

  /** One change at a time: a second click while the Bridge is still answering is ignored. */
  #submitChange(change: KeyChange): void {
    if (this.#isBusy) return;

    this.#isBusy = true;
    if (change.pending !== undefined) this.#setStatus(change.pending);

    change
      .send()
      .then((keys) => {
        change.onDone?.();
        this.#renderRows(keys);
        this.#setStatus(change.notice?.(keys) ?? change.done);
      })
      .catch((error: unknown) => this.#setStatus(errorMessage(error, change.failure), 'bad'))
      .finally(() => {
        this.#isBusy = false;
      });
  }
}

/** Mounts the card right after the "API keys" heading whenever the settings page shows. */
export function watchApiKeySettings(doc: Document, options: () => ApiKeySettingsOptions): () => void {
  const section = watchSettingsSection({
    doc,
    headingKey: API_KEYS_KEY,
    identity: alwaysShown,
    create: () => new ApiKeyCard(doc, options()),
  });
  return () => section.stop();
}
