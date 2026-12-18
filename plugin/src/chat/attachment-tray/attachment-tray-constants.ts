import type { ChatAttachment } from '../../contracts/plugin-contracts.ts';

export const ATTACHMENT_CLASS = {
  tray: 'lsai-attachments',
  notice: 'lsai-attachment-notice',
  card: 'lsai-attachment',
  preview: 'lsai-attachment-preview',
  fileMark: 'lsai-attachment-file-mark',
  name: 'lsai-attachment-name',
  remove: 'lsai-attachment-remove',
  message: 'lsai-message-attachments',
  /** On the composer while files are dragged over it. */
  dropTarget: 'lsai-drop-target',
} as const;

/** `lsai-attachment-image` or `lsai-attachment-file`. */
export const attachmentKindClass = (type: ChatAttachment['type']): string => `lsai-attachment-${type}`;

export const ATTACHMENT_TEXT = {
  label: ({ type, name }: Pick<ChatAttachment, 'type' | 'name'>) => `${type === 'image' ? 'Image' : 'File'}: ${name}`,
  imageMark: 'IMG',
  textMark: 'TXT',
  pdfMark: 'PDF',
  remove: (name: string) => `Remove ${name}`,
  pastedImage: 'Pasted image',
  readingPdf: 'Reading PDF…',
  unreadable: 'Could not attach that file.',
  imagesOnly: 'Browser-local chats accept images with a message. Use a Bridge chat for PDF, text or Markdown files.',
} as const;
