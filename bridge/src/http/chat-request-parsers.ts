import { COMPACT_SIZES, MAX_CHAT_INSTRUCTIONS } from '../chats/chat-store/index.ts';
import type { ChatOptions, ContextItem } from '../chats/chat-store/index.ts';
import { cleanAutoApprove } from '../configuration/bridge-settings/index.ts';
import type { AutoApprove } from '../configuration/bridge-settings/index.ts';
import { badRequest } from './http-error.ts';
import { isUuid, optionalString, requireObject, MAX_HTTP_BODY_BYTES } from './request-body.ts';

const MAX_FRAGMENT_ORDINAL = 10_000;

const PAGE_UUID_ERROR = '"context.pageUuid" must be a UUID';
const BLOCK_UUIDS_ERROR = '"context.blockUuids" must contain UUIDs';

const INCLUDED = true;

export type ParsedChatContext = { uuids: string[]; items: ContextItem[] };

/** The panel's native index sends at most this many retrieved sources per turn. */
export const MAX_CLIENT_RETRIEVED_SOURCES = 12;

/**
 * Optional `retrieved`: block references the panel found in its native index.
 * Only UUIDs and fragment numbers cross the wire; the bridge reads the text itself.
 */
export function parseClientRetrieved(body: Record<string, unknown>): { uuid: string; ordinal: number }[] | undefined {
  if (body.retrieved === undefined) return undefined;

  if (!Array.isArray(body.retrieved) || body.retrieved.length > MAX_CLIENT_RETRIEVED_SOURCES) {
    throw badRequest(`"retrieved" must be a list of at most ${MAX_CLIENT_RETRIEVED_SOURCES} block references`);
  }

  return body.retrieved.map((item) => {
    const candidate = item !== null && typeof item === 'object' ? (item as { uuid?: unknown; ordinal?: unknown }) : {};

    if (typeof candidate.uuid !== 'string' || !isUuid(candidate.uuid)) {
      throw badRequest('"retrieved" entries need a block UUID');
    }

    if (
      typeof candidate.ordinal !== 'number' ||
      !Number.isSafeInteger(candidate.ordinal) ||
      candidate.ordinal < 0 ||
      candidate.ordinal > MAX_FRAGMENT_ORDINAL
    ) {
      throw badRequest('"retrieved" entries need a fragment number');
    }

    return { uuid: candidate.uuid.toLowerCase(), ordinal: candidate.ordinal };
  });
}

/**
 * What the panel's note index found for each @ai note: {noteUuid: [{uuid, ordinal}]}.
 * Only notes in this event are kept; the refs are re-read through the model's privacy view.
 */
export function parseFoundNotes(
  raw: unknown,
  noteUuids: readonly string[],
): Map<string, { uuid: string; ordinal: number }[]> {
  const found = new Map<string, { uuid: string; ordinal: number }[]>();
  if (raw === undefined || raw === null) return found;

  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw badRequest('"found" must map note ids to block references');
  }

  const wanted = new Set(noteUuids.map((uuid) => uuid.toLowerCase()));

  for (const [noteUuid, refs] of Object.entries(raw as Record<string, unknown>)) {
    if (!isUuid(noteUuid)) throw badRequest('"found" keys must be note ids');
    if (!wanted.has(noteUuid.toLowerCase())) continue;

    found.set(noteUuid.toLowerCase(), parseClientRetrieved({ retrieved: refs }) ?? []);
  }

  return found;
}

/**
 * Legacy clients send pageUuid/blockUuids, which still means full context. New panels send
 * typed items so metadata-only context stays metadata-only all the way to the provider.
 */
export function parseChatContext(body: Record<string, unknown>): ParsedChatContext {
  if (body.context === undefined || body.context === null) return { uuids: [], items: [] };

  const context = requireObject(body.context, '"context" must be an object');
  const items = mergeContextItems([...legacyContextItems(context), ...typedContextItems(context.items)]);
  return { uuids: items.map((item) => item.uuid), items };
}

function legacyContextItems({ pageUuid, blockUuids = [] }: Record<string, unknown>): ContextItem[] {
  const hasPage = pageUuid !== undefined && pageUuid !== null;
  const pageItems = hasPage ? [fullContextItem(pageUuid, PAGE_UUID_ERROR)] : [];

  if (!Array.isArray(blockUuids)) {
    throw badRequest(`"context.blockUuids" must be an array`);
  }

  const blockItems = blockUuids.map((uuid) => fullContextItem(uuid, BLOCK_UUIDS_ERROR));
  return [...pageItems, ...blockItems];
}

function fullContextItem(uuid: unknown, message: string): ContextItem {
  return { uuid: requireUuidValue(uuid, message), metadata: INCLUDED, text: INCLUDED };
}

function typedContextItems(rawItems: unknown = []): ContextItem[] {
  if (!Array.isArray(rawItems)) {
    throw badRequest(`"context.items" must be an array`);
  }

  return rawItems.map((rawItem, index) => {
    const { uuid, metadata, text, source } = requireObject(rawItem, `context.items[${index}] must be an object`);

    if (typeof metadata !== 'boolean' || typeof text !== 'boolean') {
      throw badRequest(`context.items[${index}] needs boolean metadata and text`);
    }

    const itemSource: ContextItem['source'] =
      source === 'main' || source === 'sidebar' || source === 'pin' ? source : undefined;
    return {
      ...(itemSource ? { source: itemSource } : {}),
      uuid: requireUuidValue(uuid, `"context.items[${index}].uuid" must be a UUID`),
      metadata,
      text,
    };
  });
}

function requireUuidValue(value: unknown, message: string): string {
  if (typeof value !== 'string' || !isUuid(value)) throw badRequest(message);

  return value.toLowerCase();
}

/** One item per note, with everything that was asked for it. An item that asks for nothing is dropped. */
function mergeContextItems(items: readonly ContextItem[]): ContextItem[] {
  const byUuid = new Map<string, ContextItem>();

  for (const { uuid, metadata, text, source } of items) {
    if (!metadata && !text) continue;

    const earlier = byUuid.get(uuid);
    byUuid.set(uuid, {
      ...(source ? { source } : {}),
      uuid,
      metadata: earlier?.metadata === true || metadata,
      text: earlier?.text === true || text,
    });
  }

  return [...byUuid.values()];
}

/** Only listed, checked options reach Claude; unknown values never pass through. */
export function parseChatOptions(body: Record<string, unknown>): ChatOptions {
  if (body.options === undefined || body.options === null) return {};

  const options = requireObject(body.options, '"options" must be an object');
  const fallback = optionalString(options, 'fallback', MAX_HTTP_BODY_BYTES);
  const compact = parseCompactSize(options.compact);
  const instructions = optionalString(options, 'instructions', MAX_CHAT_INSTRUCTIONS)?.trim();
  const autoApprove = parseAutoApprove(options.auto);
  return {
    ...(fallback ? { fallback } : {}),
    ...(compact ? { compact } : {}),
    ...(instructions ? { instructions } : {}),
    ...(options.fast === true ? { fast: true } : {}),
    ...(autoApprove ? { auto: autoApprove } : {}),
  };
}

function parseCompactSize(value: unknown): ChatOptions['compact'] {
  if (value === undefined || value === null) return undefined;

  const compact = COMPACT_SIZES.find((compactSize) => compactSize === value);
  if (!compact) throw badRequest(`"compact" must be one of ${COMPACT_SIZES.join(', ')}`);

  return compact;
}

function parseAutoApprove(value: unknown): AutoApprove | undefined {
  if (value === undefined || value === null) return undefined;

  try {
    return cleanAutoApprove(value);
  } catch (error) {
    throw badRequest((error as Error).message);
  }
}

export type ImportedMessage = { role: 'user' | 'assistant'; text: string };

/**
 * Messages from a browser-local chat. They may quote notes only local models can read, so they
 * are always stored as local: a cloud model sees them only after you agree on the share card.
 * The panel can't label them otherwise.
 */
export function parseImportedMessages(raw: unknown): ImportedMessage[] {
  if (raw === undefined) return [];

  if (!Array.isArray(raw)) {
    throw badRequest(`"imported" must be a list of messages`);
  }

  return raw.map((entry: unknown) => {
    const message = entry as { role?: unknown; text?: unknown } | null;

    if (
      message === null ||
      typeof message !== 'object' ||
      (message.role !== 'user' && message.role !== 'assistant') ||
      typeof message.text !== 'string' ||
      message.text.trim() === ''
    ) {
      throw badRequest('each imported message needs a role (user or assistant) and text');
    }

    return { role: message.role, text: message.text };
  });
}
