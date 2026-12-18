import type { ChatAttachment, ImageAttachment, ImageMediaType } from '../contracts/plugin-contracts';
import { MAX_ATTACHMENT_NAME_CHARS } from '../../../core/src/contracts/attachment-limits.ts';
import { withPdf } from './pdf-attachment.ts';

const UNSAFE_FILE_NAME_CHARACTERS = /[\r\n\0/\\]/g;
const IMAGE_DATA_URL = /^data:(image\/(?:jpeg|png|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

const IMAGE_TYPES = new Set<ImageMediaType>(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const TEXT_TYPES = new Set(['text/plain', 'text/markdown', 'text/x-markdown']);
const PDF_NAME = /\.pdf$/i;
const TEXT_NAME = /\.(?:txt|md|markdown)$/i;

export class AttachmentError extends Error {}

function friendlyName(file: File, fallback?: string): string {
  const name = ([file.name, fallback].find(Boolean) ?? 'attachment')
    .trim()
    .replace(UNSAFE_FILE_NAME_CHARACTERS, '_')
    .slice(0, MAX_ATTACHMENT_NAME_CHARS);
  if (name === '') throw new AttachmentError('This attachment needs a file name.');

  return name;
}

function dataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new AttachmentError(`Could not read ${friendlyName(file)}.`));
    reader.onload = () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new AttachmentError(`Could not read ${friendlyName(file)}.`));
    reader.readAsDataURL(file);
  });
}

export function isPdf(file: File): boolean {
  return file.type === 'application/pdf' || PDF_NAME.test(file.name);
}

/** Reads only the formats the chat supports. It never uploads a file by itself. */
export async function readAttachment(file: File, fallbackName?: string): Promise<ChatAttachment> {
  const name = friendlyName(file, fallbackName);
  const type = file.type.toLowerCase();

  if (isPdf(file)) {
    const suffix = '.pdf';
    const label = PDF_NAME.test(name) ? name : name.slice(0, MAX_ATTACHMENT_NAME_CHARS - suffix.length) + suffix;
    const bytes = await file.arrayBuffer();
    await withPdf(bytes, (pdf) => pdf.numPages);
    const raw = await dataUrl(file);
    return { type: 'pdf', name: label, data: raw.slice(raw.indexOf(',') + 1) };
  }

  if (IMAGE_TYPES.has(type as ImageMediaType)) {
    const raw = await dataUrl(file);
    const match = IMAGE_DATA_URL.exec(raw);
    if (!match?.[1] || !match[2]) throw new AttachmentError(`${name} could not be read as an image.`);

    return { type: 'image', name, mediaType: match[1] as ImageMediaType, data: match[2] };
  }

  if (!TEXT_TYPES.has(type) && !TEXT_NAME.test(name)) {
    throw new AttachmentError(`${name} is not supported. Attach a PDF, .txt, .md, PNG, JPEG, GIF, or WebP file.`);
  }

  const text = await file.text();
  return { type: 'file', name, text };
}

export function imageSrc(image: ImageAttachment): string {
  return `data:${image.mediaType};base64,${image.data}`;
}
