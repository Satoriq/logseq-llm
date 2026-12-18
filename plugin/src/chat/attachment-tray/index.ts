import { Component } from '../../shared/dom/component.ts';
import { setChildren, updateElement, createElement, DOM_ATTRIBUTE, isNode } from '../../shared/dom/element.ts';
import type { ChatAttachment } from '../../contracts/plugin-contracts.ts';
import { isPdf, readAttachment } from '../attachment-input.ts';
import { attachmentCard } from './attachment-card.ts';
import { ATTACHMENT_CLASS, ATTACHMENT_TEXT } from './attachment-tray-constants.ts';
import { showLimitPopup } from '../chat-view/limit-popup.ts';

export { messageAttachments } from './attachment-card.ts';

const CLASS = ATTACHMENT_CLASS;
const TEXT = ATTACHMENT_TEXT;
const FILES_TYPE = 'Files';

export type AttachmentTrayOptions = {
  doc: Document;
  imagesOnly: boolean;
  /** What's staged, or whether a file is still being read, changed: Send may change with it. */
  onChange: () => void;
};

function carriesFiles(transfer: DataTransfer | null): transfer is DataTransfer {
  return (
    transfer !== null &&
    (transfer.types.includes(FILES_TYPE) ||
      transfer.files.length > 0 ||
      [...transfer.items].some((item) => item.kind === 'file'))
  );
}

/**
 * The files and images staged for the next message, read in the panel. Nothing leaves the computer
 * until you press Send. `root` is the row of cards; `notice` says why a file wasn't attached.
 */
export class AttachmentTray extends Component {
  readonly notice: HTMLElement;
  readonly #options: AttachmentTrayOptions;
  #items: ChatAttachment[] = [];
  #reading = 0;

  constructor(options: AttachmentTrayOptions) {
    super(createElement(options.doc, 'div', { className: CLASS.tray, hidden: true }));
    this.#options = options;
    this.notice = createElement(options.doc, 'div', {
      className: CLASS.notice,
      hidden: true,
      attributes: { [DOM_ATTRIBUTE.role]: 'status', [DOM_ATTRIBUTE.ariaLive]: 'polite' },
    });
  }

  get items(): readonly ChatAttachment[] {
    return this.#items;
  }

  /** A file is still being read: the message isn't ready to send. */
  get isReading(): boolean {
    return this.#reading > 0;
  }

  setNotice(text: string | null): void {
    updateElement(this.notice, { hidden: text === null, text: text ?? '' });
  }

  /** Stages `items` again, as after a message that couldn't be sent. */
  replace(items: readonly ChatAttachment[]): void {
    this.#items = [...items];
    this.#render();
  }

  /** Empties the tray and its notice once a message carried them away. */
  clear(): void {
    this.setNotice(null);
    this.replace([]);
  }

  /** Claim file drags inside this chat before Logseq handles them as graph assets. */
  acceptDrops(zone: HTMLElement, composer: HTMLElement): void {
    const options = { signal: this.signal, capture: true };

    const highlight = (active: boolean): void => {
      composer.classList.toggle(CLASS.dropTarget, active);
    };

    const over = (event: DragEvent): void => {
      const transfer = event.dataTransfer;
      if (!carriesFiles(transfer)) return;

      event.preventDefault();
      event.stopPropagation();
      transfer.dropEffect = 'copy';
      highlight(true);
    };

    zone.addEventListener('dragenter', over, options);
    zone.addEventListener('dragover', over, options);
    zone.addEventListener(
      'dragleave',
      (event) => {
        const entered = event.relatedTarget;
        if (!(isNode(entered) && zone.contains(entered))) highlight(false);
      },
      options,
    );
    zone.addEventListener(
      'drop',
      (event) => {
        highlight(false);
        const transfer = event.dataTransfer;
        if (!carriesFiles(transfer)) return;

        event.preventDefault();
        event.stopPropagation();
        // Copy the files synchronously, before the drop event loses access to them.
        const files = transfer.files.length
          ? [...transfer.files]
          : [...transfer.items].map((item) => item.getAsFile()).filter((file): file is File => file !== null);
        if (!files.length) this.setNotice(TEXT.unreadable);
        else void this.attach(files);
      },
      options,
    );
  }

  /** A pasted image is staged; any other paste stays ordinary text. */
  acceptPastedImages(input: HTMLElement): void {
    input.addEventListener(
      'paste',
      (event) => {
        const images = [...(event.clipboardData?.items ?? [])]
          .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
          .map((item) => item.getAsFile())
          .filter((file): file is File => file !== null);
        if (images.length === 0) return;

        event.preventDefault();
        void this.attach(images, TEXT.pastedImage);
      },
      { signal: this.signal },
    );
  }

  /** Reads `files` in the panel and stages the ones the chat supports; the notice names the rest. */
  async attach(files: readonly File[], fallbackName?: string): Promise<void> {
    if (files.length === 0) return;

    this.#reading++;
    this.#options.onChange();
    const errors: string[] = [];

    try {
      for (const file of files) {
        try {
          await this.#readFile(file, fallbackName);
        } catch (error) {
          errors.push(error instanceof Error ? error.message : TEXT.unreadable);
        }
      }
    } finally {
      this.#reading--;
      this.#render();
      if (errors.length) showLimitPopup(this.#options.doc, errors.join(' '), { context: { source: 'attachment' } });

      this.setNotice(errors.length > 0 ? errors.join(' ') : null);
      this.#options.onChange();
    }
  }

  async #readFile(file: File, fallbackName?: string): Promise<void> {
    const pdf = isPdf(file);
    if (this.#options.imagesOnly && (pdf || !file.type.startsWith('image/'))) throw new Error(TEXT.imagesOnly);
    if (pdf) this.setNotice(TEXT.readingPdf);

    const attachment = await readAttachment(file, fallbackName);
    if (this.#options.imagesOnly && attachment.type !== 'image') throw new Error(TEXT.imagesOnly);

    this.#items.push(attachment);
  }

  #remove(index: number): void {
    this.#items.splice(index, 1);
    this.setNotice(null);
    this.#render();
  }

  #render(): void {
    const { doc } = this.#options;
    updateElement(this.root, { hidden: this.#items.length === 0 });
    setChildren(
      this.root,
      this.#items.map((attachment, index) =>
        attachmentCard(doc, attachment, { signal: this.signal, onRemove: () => this.#remove(index) }),
      ),
    );
    this.#options.onChange();
  }
}
