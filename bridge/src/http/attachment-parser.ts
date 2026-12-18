import { MAX_ATTACHMENT_NAME_CHARS } from '../../../core/src/contracts/attachment-limits.ts';
import { IMAGE_MEDIA_TYPES } from '../chats/chat-store/index.ts';
import type { ChatAttachment, ImageMediaType } from '../chats/chat-store/index.ts';
import { imageTypeFromBytes } from '../shared/image-signatures.ts';
import { badRequest } from './http-error.ts';
import { requireObject } from './request-body.ts';

const UNSAFE_FILE_NAME_CHARACTER = /[\0\r\n/\\]/;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64_GROUP = 4;
const TEXT_ATTACHMENT_NAME = /\.(?:txt|md|markdown)$/i;

const PDF_NAME = /\.pdf$/i;
const PDF_HEADER = Buffer.from('%PDF-');
const PDF_PREFIX_CHARS = 8;

/** Only explicit user attachments enter a chat. */
export function parseChatAttachments(body: Record<string, unknown>): ChatAttachment[] {
  const rawAttachments = body.attachments;
  if (rawAttachments === undefined || rawAttachments === null) return [];
  if (!Array.isArray(rawAttachments)) throw badRequest('"attachments" must be a list');

  return rawAttachments.map((entry, index) => parseAttachment(entry, index + 1));
}

/** `position` counts from 1, as the user sees the attachments. */
function parseAttachment(value: unknown, position: number): ChatAttachment {
  const attachment = requireObject(value, `attachment ${position} must be an object`);
  const name = attachmentName(attachment.name, position);
  if (attachment.type === 'file') return textAttachment(name, attachment.text, position);
  if (attachment.type === 'image') return imageAttachment(name, attachment, position);

  if (attachment.type === 'pdf') {
    const { data } = attachment;

    if (
      !PDF_NAME.test(name) ||
      typeof data !== 'string' ||
      data.length % BASE64_GROUP ||
      !BASE64_RE.test(data) ||
      !Buffer.from(data.slice(0, PDF_PREFIX_CHARS), 'base64').subarray(0, PDF_HEADER.length).equals(PDF_HEADER)
    ) {
      throw badRequest(`attachment ${position} is not a valid PDF`);
    }

    return { type: 'pdf', name, data };
  }

  throw badRequest(`attachment ${position} must be a text file, PDF or image`);
}

function attachmentName(raw: unknown, position: number): string {
  if (typeof raw !== 'string') throw badRequest(`attachment ${position} needs a file name`);

  const name = raw.trim();

  if (name === '' || name.length > MAX_ATTACHMENT_NAME_CHARS || UNSAFE_FILE_NAME_CHARACTER.test(name)) {
    throw badRequest(`attachment ${position} has an invalid file name`);
  }

  return name;
}

function textAttachment(name: string, text: unknown, position: number): ChatAttachment {
  if (!TEXT_ATTACHMENT_NAME.test(name)) throw badRequest(`text attachment ${position} must be a .txt or .md file`);
  if (typeof text !== 'string') throw badRequest(`text attachment ${position} needs text`);

  return { type: 'file', name, text };
}

function imageAttachment(name: string, { mediaType, data }: Record<string, unknown>, position: number): ChatAttachment {
  if (!isImageMediaType(mediaType)) throw badRequest(`image attachment ${position} must be JPEG, PNG, GIF or WebP`);
  if (typeof data !== 'string') throw badRequest(`image attachment ${position} needs base64 data`);

  if (data.length % BASE64_GROUP !== 0 || !BASE64_RE.test(data)) {
    throw badRequest(`image attachment ${position} is not valid base64`);
  }

  // Reject a mislabeled blob before it reaches a model's image decoder.
  if (imageTypeFromBytes(Buffer.from(data, 'base64')) !== mediaType) {
    throw badRequest(`image attachment ${position} is not a valid ${mediaType}`);
  }

  return { type: 'image', name, mediaType, data };
}

function isImageMediaType(value: unknown): value is ImageMediaType {
  return (IMAGE_MEDIA_TYPES as readonly unknown[]).includes(value);
}
