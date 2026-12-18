import type { ChatAttachment } from '../../contracts/plugin-contracts.ts';
import { createButton } from '../../shared/dom/buttons.ts';
import { createElement, DOM_ATTRIBUTE, setAttributes, updateElement } from '../../shared/dom/element.ts';
import { icon } from '../../shared/icon-library/index.ts';
import { openMenu } from '../../shared/popup-menu/index.ts';
import type { MenuRow } from '../../shared/popup-menu/index.ts';
import { convertPdfs } from '../pdf-attachment.ts';
import { AttachmentTray } from '../attachment-tray/index.ts';
import type { ContextChips } from '../context-chips/index.ts';
import { DictationButton, insertDictatedText } from '../dictation-button/index.ts';
import type { DictationPort, MicrophoneHelp } from '../dictation-button/types.ts';
import type { ModelControls } from '../model-controls/index.ts';
import { COMPOSER_CLASS, COMPOSER_SIZE, COMPOSER_TEXT } from './chat-view-constants.ts';

export type Draft = { text: string; attachments: readonly ChatAttachment[] };

export type ComposerOptions = {
  doc: Document;
  isBrowserLocal: boolean;
  controls: ModelControls;
  contextChips: ContextChips;
  /** Absent hides the mic. */
  dictation: { port: DictationPort; microphoneHelp: MicrophoneHelp } | null;
  /** A question above the box must be answered first. */
  isHeld: () => boolean;
  onSend: () => void;
  onStop: () => void;
  chatMenu: () => MenuRow[];
  settingsMenu: () => MenuRow[];
};

/**
 * The prompt, its actions, and the context/model choices as one composed control. Keeping the
 * metadata inside the same surface makes the next action obvious instead of leaving a detached
 * technical footer underneath the input.
 */
export class Composer {
  readonly root: HTMLElement;
  readonly #options: ComposerOptions;
  readonly #input: HTMLTextAreaElement;
  readonly #send: HTMLButtonElement;
  readonly #stop: HTMLButtonElement;
  /** Files staged in this composer. They are sent only when Send is pressed. */
  readonly #attachments: AttachmentTray;
  /** The mic, when browser-local speech is available: dictated text goes into the draft. */
  readonly #dictation: DictationButton | null;
  readonly #listeners = new AbortController();
  #isBusy = false;
  #preparing = false;

  constructor(options: ComposerOptions, dropZone: HTMLElement) {
    const { doc, dictation } = options;
    this.#options = options;
    this.#attachments = new AttachmentTray({ doc, imagesOnly: options.isBrowserLocal, onChange: () => this.refresh() });
    this.#input = this.#createInput();
    this.#dictation =
      dictation && new DictationButton({ doc, ...dictation, onText: (text) => this.#insertDictation(text) });
    this.#send = createButton(doc, {
      className: COMPOSER_CLASS.send,
      title: COMPOSER_TEXT.send,
      icon: icon(doc, 'up'),
      onClick: options.onSend,
      signal: this.#listeners.signal,
    });
    this.#stop = createButton(doc, {
      className: COMPOSER_CLASS.stop,
      title: COMPOSER_TEXT.stop,
      icon: icon(doc, 'stop'),
      onClick: options.onStop,
      signal: this.#listeners.signal,
    });
    this.root = createElement(doc, 'div', {
      className: COMPOSER_CLASS.root,
      children: [
        options.contextChips.root,
        this.#attachments.root,
        this.#input,
        this.#attachments.notice,
        this.#dictation?.notice,
        this.#createActions(),
        this.#createChoices(),
      ],
    });
    this.#attachments.acceptPastedImages(this.#input);
    this.#attachments.acceptDrops(dropZone, this.root);
    this.setBusy(false);
    this.setCancelling(false);
  }

  get draft(): Draft {
    return { text: this.#input.value.trim(), attachments: [...this.#attachments.items] };
  }

  /** Nothing is typed or attached. */
  get isEmpty(): boolean {
    return this.#input.value.trim() === '' && this.#attachments.items.length === 0;
  }

  get isFocused(): boolean {
    return this.#options.doc.activeElement === this.#input;
  }

  /** A message could go now, as far as the box itself is concerned. */
  get isReady(): boolean {
    if (this.#options.isBrowserLocal && !this.#input.value.trim()) return false;

    return !this.#preparing && !this.isEmpty && !this.#options.isHeld() && !this.#attachments.isReading;
  }

  /** Keep the original draft intact if conversion fails or the user edits it during rendering. */
  async prepareDraft(draft: Draft): Promise<Draft | null> {
    const { controls, doc } = this.#options;
    const { providerId, modelId, provider } = controls;
    if (provider?.pdfInput || !draft.attachments.some((item) => item.type === 'pdf')) return draft;

    this.#preparing = true;
    this.refresh();
    const images = providerId === 'codex' && provider?.imageInput === true;
    this.explain(images ? 'Rendering PDF pages for Codex…' : 'Extracting PDF text…');

    try {
      const attachments = await convertPdfs(draft.attachments, { doc, images });
      this.#attachments.setNotice(null);
      if (!this.#sameDraft(draft, providerId, modelId)) return null;

      return { text: draft.text, attachments };
    } catch (error) {
      this.explain(error instanceof Error ? error.message : 'Could not prepare this PDF.');
      return null;
    } finally {
      this.#preparing = false;
      this.refresh();
    }
  }

  #sameDraft(draft: Draft, providerId: string, modelId: string): boolean {
    const { controls } = this.#options;
    const current = this.draft;
    return (
      !this.#listeners.signal.aborted &&
      !this.#options.isHeld() &&
      !this.#attachments.isReading &&
      providerId === controls.providerId &&
      modelId === controls.modelId &&
      current.text === draft.text &&
      current.attachments.length === draft.attachments.length &&
      current.attachments.every((item, index) => item === draft.attachments[index])
    );
  }

  focus(): void {
    this.#input.focus();
  }

  clear(): void {
    this.setText('');
    this.#attachments.clear();
  }

  setText(text: string): void {
    this.#input.value = text;
    this.refresh();
  }

  /** Puts back a message that couldn't be sent. */
  restore({ text, attachments }: Draft): void {
    this.setText(text);
    this.#attachments.replace(attachments);
  }

  explain(notice: string): void {
    this.#attachments.setNotice(notice);
  }

  setBusy(isBusy: boolean): void {
    this.#isBusy = isBusy;
    const { isBrowserLocal } = this.#options;
    // Sending while one reply runs adds a FIFO request; Stop still affects only the active one.
    updateElement(this.#stop, { hidden: !isBusy });
    this.#input.disabled = isBrowserLocal && isBusy;
    this.#input.placeholder =
      COMPOSER_TEXT.placeholder[isBrowserLocal ? 'browserLocal' : 'bridge'][isBusy ? 'busy' : 'idle'];
    this.refresh();
  }

  toggleMicrophone(): void {
    this.#dictation?.root.click();
  }

  setCancelling(isCancelling: boolean): void {
    this.#stop.classList.toggle(COMPOSER_CLASS.cancelling, isCancelling);
    this.#stop.disabled = isCancelling;
    updateElement(this.#stop, { title: isCancelling ? COMPOSER_TEXT.cancelling : COMPOSER_TEXT.stop });
    setAttributes(this.#stop, {
      [DOM_ATTRIBUTE.ariaLabel]: isCancelling ? COMPOSER_TEXT.cancellingLabel : COMPOSER_TEXT.stop,
      [DOM_ATTRIBUTE.ariaBusy]: String(isCancelling),
    });
  }

  /** After the draft changed, or what holds it. */
  refresh(): void {
    this.#resizeInput();
    this.#send.disabled = !this.isReady || (this.#options.isBrowserLocal && this.#isBusy);
  }

  destroy(): void {
    this.#listeners.abort();
    this.#attachments.destroy();
    this.#dictation?.destroy();
  }

  #createInput(): HTMLTextAreaElement {
    const { doc, isBrowserLocal, onSend } = this.#options;
    const input = createElement(doc, 'textarea', {
      className: COMPOSER_CLASS.input,
      title: COMPOSER_TEXT.inputTitle[isBrowserLocal ? 'browserLocal' : 'bridge'],
    });
    input.rows = 2;
    input.addEventListener('input', () => this.refresh(), { signal: this.#listeners.signal });
    input.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          onSend();
        } else if (event.key === 'Escape') input.blur();
      },
      { signal: this.#listeners.signal },
    );
    return input;
  }

  #gap(): HTMLElement {
    return createElement(this.#options.doc, 'span', { className: COMPOSER_CLASS.gap });
  }

  #createActions(): HTMLElement {
    const { doc, controls, chatMenu } = this.#options;
    const more = createButton(doc, {
      className: COMPOSER_CLASS.moreButton,
      title: COMPOSER_TEXT.more,
      icon: icon(doc, 'plus'),
      onClick: () => openMenu(more, chatMenu()),
      signal: this.#listeners.signal,
    });

    return createElement(doc, 'div', {
      className: COMPOSER_CLASS.actions,
      children: [more, controls.web, this.#gap(), controls.fast, this.#dictation?.root, this.#stop, this.#send],
    });
  }

  #createChoices(): HTMLElement {
    const { doc, controls, contextChips, settingsMenu } = this.#options;
    const settings = createButton(doc, {
      className: COMPOSER_CLASS.settingsButton,
      title: COMPOSER_TEXT.settings,
      icon: icon(doc, 'settings'),
      onClick: () => openMenu(settings, settingsMenu()),
      signal: this.#listeners.signal,
    });
    const { engine, permission, model, effort } = controls;
    return createElement(doc, 'div', {
      className: COMPOSER_CLASS.choices,
      children: [engine, contextChips.slot, this.#gap(), permission, model, effort, settings],
    });
  }

  /** Puts dictated text at the caret, as if typed. */
  #insertDictation(text: string): void {
    const input = this.#input;
    const draft = insertDictatedText(
      { value: input.value, start: input.selectionStart, end: input.selectionEnd },
      text,
    );
    input.value = draft.value;
    input.focus();
    input.setSelectionRange(draft.caret, draft.caret);
    this.refresh();
  }

  /** Let drafts grow to six lines, then scroll only inside the textarea. */
  #resizeInput(): void {
    const { style } = this.#input;
    style.height = 'auto';
    const lineHeight = this.#options.doc.defaultView?.getComputedStyle(this.#input).lineHeight ?? '';
    const line = Number.parseFloat(lineHeight) || COMPOSER_SIZE.fallbackLineHeightPx;
    const maximum = line * COMPOSER_SIZE.maxLines + COMPOSER_SIZE.verticalPaddingPx;
    const needed = this.#input.scrollHeight;
    style.height = `${Math.min(needed, maximum)}px`;
    style.overflowY = needed > maximum ? 'auto' : 'hidden';
  }
}
