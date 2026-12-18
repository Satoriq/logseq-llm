import { createButton } from '../../shared/dom/buttons.ts';
import { createElement } from '../../shared/dom/element.ts';
import { icon } from '../../shared/icon-library/index';
import type { ChatAttachment } from '../../contracts/plugin-contracts.ts';
import { safeImageSrc } from '../chat-view-utils.ts';
import { ATTACHMENT_CLASS, ATTACHMENT_TEXT, attachmentKindClass } from './attachment-tray-constants.ts';

const CLASS = ATTACHMENT_CLASS;
const TEXT = ATTACHMENT_TEXT;

export type AttachmentRemoval = { signal: AbortSignal; onRemove: () => void };

function preview(doc: Document, attachment: ChatAttachment): HTMLElement {
  const src = attachment.type === 'image' ? safeImageSrc(attachment) : null;

  if (src === null) {
    const mark = { image: TEXT.imageMark, file: TEXT.textMark, pdf: TEXT.pdfMark }[attachment.type];
    return createElement(doc, 'span', { className: CLASS.fileMark, text: mark });
  }

  const image = createElement(doc, 'img', { className: CLASS.preview });
  image.alt = attachment.name;
  image.src = src;
  return image;
}

/**
 * A small, local-only card for a file or image: staged in the composer (with a remove button) or
 * shown on a sent message. Image data is only ever set as a checked `src`, never put into HTML.
 */
export function attachmentCard(doc: Document, attachment: ChatAttachment, removal?: AttachmentRemoval): HTMLElement {
  return createElement(doc, 'div', {
    className: `${CLASS.card} ${attachmentKindClass(attachment.type)}`,
    title: TEXT.label(attachment),
    children: [
      preview(doc, attachment),
      createElement(doc, 'span', { className: CLASS.name, text: attachment.name }),
      removal &&
        createButton(doc, {
          className: CLASS.remove,
          title: TEXT.remove(attachment.name),
          icon: icon(doc, 'close'),
          signal: removal.signal,
          onClick: removal.onRemove,
        }),
    ],
  });
}

/** The files a sent message carried, or null when it carried none. */
export function messageAttachments(doc: Document, attachments: readonly ChatAttachment[]): HTMLElement | null {
  if (attachments.length === 0) return null;

  return createElement(doc, 'div', {
    className: CLASS.message,
    children: attachments.map((attachment) => attachmentCard(doc, attachment)),
  });
}
