import type { IncomingMessage } from 'node:http';
import { COMPACT_SIZES, IMAGE_MEDIA_TYPES, MAX_CHAT_INSTRUCTIONS } from '../chats/chat-store/index.ts';
import type { ChatAttachment, ChatOptions, ImageMediaType } from '../chats/chat-store/index.ts';
import type { ContextItem } from '../chats/chat-store/index.ts';
import { cleanAutoApprove } from '../configuration/bridge-settings/index.ts';
import { HttpError } from './http-error.ts';

/** Enough for a few normal screenshots after base64 encoding, still bounded on localhost. */
export const MAX_HTTP_BODY_BYTES = 12 * 1024 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_TOTAL_BYTES = 8 * 1024 * 1024;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const TEXT_ATTACHMENT_NAME = /\.(?:txt|md|markdown)$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export async function readJsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const contentType = (request.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
  if (contentType !== 'application/json') throw new HttpError(415, 'Content-Type must be application/json');
  const declaredLength = Number(request.headers['content-length'] ?? '0');
  if (declaredLength > MAX_HTTP_BODY_BYTES) throw new HttpError(413, 'body too large');
  const bodyChunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of request) {
    const chunkBuffer = chunk as Buffer;
    totalBytes += chunkBuffer.length;
    if (totalBytes > MAX_HTTP_BODY_BYTES) throw new HttpError(413, 'body too large');
    bodyChunks.push(chunkBuffer);
  }
  const bodyText = Buffer.concat(bodyChunks).toString('utf8');
  if (bodyText.trim() === '') return {};
  let parsedBody: unknown;
  try {
    parsedBody = JSON.parse(bodyText);
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
  if (parsedBody === null || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
    throw new HttpError(400, 'body must be a JSON object');
  }
  return parsedBody as Record<string, unknown>;
}

export function optionalString(body: Record<string, unknown>, key: string, max: number): string | undefined {
  const value = body[key];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new HttpError(400, `"${key}" must be a string`);
  if (value.length > max) throw new HttpError(400, `"${key}" is too long`);
  return value;
}

function attachmentName(raw: unknown, index: number): string {
  if (typeof raw !== 'string') throw new HttpError(400, `attachment ${index + 1} needs a file name`);
  const name = raw.trim();
  if (name === '' || name.length > 160 || /[\0\r\n/\\]/.test(name)) throw new HttpError(400, `attachment ${index + 1} has an invalid file name`);
  return name;
}

function imageBytes(data: string, index: number): number {
  if (data.length === 0 || !BASE64_RE.test(data)) throw new HttpError(400, `image attachment ${index + 1} is not valid base64`);
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return (data.length / 4) * 3 - padding;
}

/** Reject a mislabeled blob before it reaches a model's image decoder. */
function imageLooksLike(mediaType: ImageMediaType, data: string): boolean {
  const bytes = Buffer.from(data, 'base64');
  if (mediaType === 'image/png') return bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mediaType === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mediaType === 'image/gif') return bytes.length >= 6 && (bytes.subarray(0, 6).toString('ascii') === 'GIF87a' || bytes.subarray(0, 6).toString('ascii') === 'GIF89a');
  return bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP';
}

/** Only deliberate text/Markdown files and common raster images enter a chat. */
export function parseChatAttachments(body: Record<string, unknown>): ChatAttachment[] {
  const rawAttachments = body.attachments;
  if (rawAttachments === undefined || rawAttachments === null) return [];
  if (!Array.isArray(rawAttachments)) throw new HttpError(400, '"attachments" must be a list');
  let totalImageBytes = 0;
  const attachments: ChatAttachment[] = [];
  for (const [index, value] of rawAttachments.entries()) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, `attachment ${index + 1} must be an object`);
    const attachment = value as Record<string, unknown>;
    const name = attachmentName(attachment.name, index);
    if (attachment.type === 'file') {
      if (!TEXT_ATTACHMENT_NAME.test(name)) throw new HttpError(400, `text attachment ${index + 1} must be a .txt or .md file`);
      if (typeof attachment.text !== 'string') throw new HttpError(400, `text attachment ${index + 1} needs text`);
      attachments.push({ type: 'file', name, text: attachment.text });
      continue;
    }
    if (attachment.type === 'image') {
      if (typeof attachment.mediaType !== 'string' || !(IMAGE_MEDIA_TYPES as readonly string[]).includes(attachment.mediaType)) {
        throw new HttpError(400, `image attachment ${index + 1} must be JPEG, PNG, GIF or WebP`);
      }
      if (typeof attachment.data !== 'string') throw new HttpError(400, `image attachment ${index + 1} needs base64 data`);
      const bytes = imageBytes(attachment.data, index);
      if (bytes > MAX_IMAGE_BYTES) throw new HttpError(413, `image attachment ${index + 1} is larger than ${MAX_IMAGE_BYTES / 1024 / 1024} MB`);
      if (!imageLooksLike(attachment.mediaType as ImageMediaType, attachment.data)) throw new HttpError(400, `image attachment ${index + 1} is not a valid ${attachment.mediaType}`);
      totalImageBytes += bytes;
      if (totalImageBytes > MAX_IMAGE_TOTAL_BYTES) throw new HttpError(413, `image attachments total more than ${MAX_IMAGE_TOTAL_BYTES / 1024 / 1024} MB`);
      attachments.push({ type: 'image', name, mediaType: attachment.mediaType as ImageMediaType, data: attachment.data });
      continue;
    }
    throw new HttpError(400, `attachment ${index + 1} must be a text file or image`);
  }
  return attachments;
}

export type ParsedChatContext = { uuids: string[]; items: ContextItem[] };

/**
 * Legacy clients send pageUuid/blockUuids, which still means full context. New panels send
 * typed items so metadata-only context stays metadata-only all the way to the provider.
 */
/** The panel's native index sends at most this many retrieved sources per turn. */
export const MAX_CLIENT_RETRIEVED_SOURCES = 12;

/**
 * Optional `retrieved`: block references the panel found in its native index.
 * Only UUIDs and fragment numbers cross the wire; the bridge reads the text itself.
 */
export function parseClientRetrieved(body: Record<string, unknown>): { uuid: string; ordinal: number }[] | undefined {
  if (body.retrieved === undefined) return undefined;
  if (!Array.isArray(body.retrieved) || body.retrieved.length > MAX_CLIENT_RETRIEVED_SOURCES) {
    throw new HttpError(400, `"retrieved" must be a list of at most ${MAX_CLIENT_RETRIEVED_SOURCES} block references`);
  }
  return body.retrieved.map((item) => {
    const candidate = item !== null && typeof item === 'object' ? (item as { uuid?: unknown; ordinal?: unknown }) : {};
    if (typeof candidate.uuid !== 'string' || !isUuid(candidate.uuid)) throw new HttpError(400, '"retrieved" entries need a block UUID');
    if (typeof candidate.ordinal !== 'number' || !Number.isSafeInteger(candidate.ordinal) || candidate.ordinal < 0 || candidate.ordinal > 10_000) {
      throw new HttpError(400, '"retrieved" entries need a fragment number');
    }
    return { uuid: candidate.uuid.toLowerCase(), ordinal: candidate.ordinal };
  });
}

/**
 * What the panel's note index found for each @ai note: {noteUuid: [{uuid, ordinal}]}.
 * Only notes in this event are kept; the refs are re-read through the model's privacy view.
 */
export function parseFoundNotes(raw: unknown, noteUuids: readonly string[]): Map<string, { uuid: string; ordinal: number }[]> {
  const found = new Map<string, { uuid: string; ordinal: number }[]>();
  if (raw === undefined || raw === null) return found;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new HttpError(400, '"found" must map note ids to block references');
  const wanted = new Set(noteUuids.map((uuid) => uuid.toLowerCase()));
  for (const [noteUuid, refs] of Object.entries(raw as Record<string, unknown>)) {
    if (!isUuid(noteUuid)) throw new HttpError(400, '"found" keys must be note ids');
    if (!wanted.has(noteUuid.toLowerCase())) continue;
    found.set(noteUuid.toLowerCase(), parseClientRetrieved({ retrieved: refs }) ?? []);
  }
  return found;
}

export function parseChatContext(body: Record<string, unknown>): ParsedChatContext {
  const rawContext = body.context;
  if (rawContext === undefined || rawContext === null) return { uuids: [], items: [] };
  if (typeof rawContext !== 'object' || Array.isArray(rawContext)) throw new HttpError(400, '"context" must be an object');
  const context = rawContext as Record<string, unknown>;
  const byUuid = new Map<string, ContextItem>();
  const add = (rawUuid: unknown, metadata: boolean, text: boolean, key: string): void => {
    if (typeof rawUuid !== 'string' || !isUuid(rawUuid)) throw new HttpError(400, `"${key}" must be a UUID`);
    if (!metadata && !text) return;
    const uuid = rawUuid.toLowerCase();
    const earlier = byUuid.get(uuid);
    byUuid.set(uuid, { uuid, metadata: earlier?.metadata === true || metadata, text: earlier?.text === true || text });
  };
  if (context.pageUuid !== undefined && context.pageUuid !== null) {
    add(context.pageUuid, true, true, 'context.pageUuid');
  }
  if (context.blockUuids !== undefined) {
    if (!Array.isArray(context.blockUuids) || context.blockUuids.length > 200) throw new HttpError(400, '"context.blockUuids" must be an array (max 200)');
    for (const blockUuid of context.blockUuids) {
      if (typeof blockUuid !== 'string' || !isUuid(blockUuid)) throw new HttpError(400, '"context.blockUuids" must contain UUIDs');
      add(blockUuid, true, true, 'context.blockUuids');
    }
  }
  if (context.items !== undefined) {
    if (!Array.isArray(context.items) || context.items.length > 20) throw new HttpError(400, '"context.items" must be an array (max 20)');
    for (const [index, rawItem] of context.items.entries()) {
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) throw new HttpError(400, `context.items[${index}] must be an object`);
      const item = rawItem as Record<string, unknown>;
      if (typeof item.metadata !== 'boolean' || typeof item.text !== 'boolean') throw new HttpError(400, `context.items[${index}] needs boolean metadata and text`);
      add(item.uuid, item.metadata, item.text, `context.items[${index}].uuid`);
    }
  }
  const items = [...byUuid.values()];
  return { uuids: items.map((item) => item.uuid), items };
}

/** Only listed, checked options reach Claude; unknown values never pass through. */
export function parseChatOptions(body: Record<string, unknown>): ChatOptions {
  const rawOptions = body.options;
  if (rawOptions === undefined || rawOptions === null) return {};
  if (typeof rawOptions !== 'object' || Array.isArray(rawOptions)) throw new HttpError(400, '"options" must be an object');
  const options = rawOptions as Record<string, unknown>;
  const fallback = optionalString(options, 'fallback', 128);
  const compact = COMPACT_SIZES.find((compactSize) => compactSize === options.compact);
  if (options.compact !== undefined && options.compact !== null && !compact) throw new HttpError(400, `"compact" must be one of ${COMPACT_SIZES.join(', ')}`);
  const instructions = optionalString(options, 'instructions', MAX_CHAT_INSTRUCTIONS)?.trim();
  let autoApprove;
  try {
    autoApprove = options.auto === undefined || options.auto === null ? undefined : cleanAutoApprove(options.auto);
  } catch (error) {
    throw new HttpError(400, (error as Error).message);
  }
  return { ...(fallback ? { fallback } : {}), ...(compact ? { compact } : {}), ...(instructions ? { instructions } : {}), ...(options.fast === true ? { fast: true } : {}), ...(autoApprove ? { auto: autoApprove } : {}) };
}

/** A chat carried over from the panel's browser-local engine: at most this many messages. */
export const MAX_IMPORTED_MESSAGES = 500;

export type ImportedMessage = { role: 'user' | 'assistant'; text: string };

/**
 * Messages from a browser-local chat. They may quote notes only local models can read, so they
 * are always stored as local: a cloud model sees them only after you agree on the share card.
 * The panel can't label them otherwise.
 */
export function parseImportedMessages(raw: unknown): ImportedMessage[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_IMPORTED_MESSAGES) throw new HttpError(400, `"imported" must be a list of at most ${MAX_IMPORTED_MESSAGES} messages`);
  return raw.map((entry: unknown) => {
    const message = entry as { role?: unknown; text?: unknown } | null;
    if (message === null || typeof message !== 'object' || (message.role !== 'user' && message.role !== 'assistant') || typeof message.text !== 'string' || message.text.trim() === '') {
      throw new HttpError(400, 'each imported message needs a role (user or assistant) and text');
    }
    return { role: message.role, text: message.text };
  });
}
