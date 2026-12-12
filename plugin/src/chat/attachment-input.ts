import type { ChatAttachment, ImageAttachment, ImageMediaType } from '../contracts/plugin-contracts';

/** Kept in step with bridge/src/http/bridge-http-server.ts; the bridge remains the enforcement point. */
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_IMAGE_TOTAL_BYTES = 8 * 1024 * 1024;

const IMAGE_TYPES = new Set<ImageMediaType>(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const TEXT_TYPES = new Set(['text/plain', 'text/markdown', 'text/x-markdown']);
const TEXT_NAME = /\.(?:txt|md|markdown)$/i;

export class AttachmentError extends Error {}

function friendlyName(file: File, fallback?: string): string {
  const name = (file.name || fallback || 'attachment').trim().replace(/[\r\n\0/\\]/g, '_').slice(0, 160);
  if (name === '') throw new AttachmentError('This attachment needs a file name.');
  return name;
}

function dataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new AttachmentError(`Could not read ${friendlyName(file)}.`));
    reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new AttachmentError(`Could not read ${friendlyName(file)}.`)));
    reader.readAsDataURL(file);
  });
}

/** Reads only the formats the chat supports. It never uploads a file by itself. */
export async function readAttachment(file: File, fallbackName?: string): Promise<ChatAttachment> {
  const name = friendlyName(file, fallbackName);
  const type = file.type.toLowerCase();
  if (IMAGE_TYPES.has(type as ImageMediaType)) {
    if (file.size > MAX_IMAGE_BYTES) throw new AttachmentError(`${name} is larger than 4 MB.`);
    const raw = await dataUrl(file);
    const match = /^data:(image\/(?:jpeg|png|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(raw);
    if (!match?.[1] || !match[2]) throw new AttachmentError(`${name} could not be read as an image.`);
    return { type: 'image', name, mediaType: match[1] as ImageMediaType, data: match[2] };
  }
  if (!TEXT_TYPES.has(type) && !TEXT_NAME.test(name)) throw new AttachmentError(`${name} is not supported. Attach a .txt, .md, PNG, JPEG, GIF, or WebP file.`);
  const text = await file.text();
  return { type: 'file', name, text };
}

export function attachmentImageBytes(attachments: readonly ChatAttachment[]): number {
  return attachments.reduce((total, attachment) => total + (attachment.type === 'image' ? Math.floor((attachment.data.length * 3) / 4) - (attachment.data.endsWith('==') ? 2 : attachment.data.endsWith('=') ? 1 : 0) : 0), 0);
}

export function imageSrc(image: ImageAttachment): string {
  return `data:${image.mediaType};base64,${image.data}`;
}

