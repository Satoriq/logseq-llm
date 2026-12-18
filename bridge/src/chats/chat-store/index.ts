import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { appendFile, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFileAtomic } from '../../configuration/bridge-configuration/index.ts';
import type { BridgeEvent } from '../chat-event-log/index.ts';
import { isRecord, isLowercaseUuid } from '../../../../core/src/shared/guards.ts';
import type { ChatMeta, ChatViewer, ImageAttachment, PdfAttachment, MessageAudience, StoredMessage } from './types.ts';

const METADATA_FILE_NAME = /^(.+)\.meta\.json$/;

export { COMPACT_SIZES, IMAGE_MEDIA_TYPES } from './types.ts';
export type {
  ChatAttachment,
  ChatMeta,
  CodexSession,
  ChatOptions,
  ChatShare,
  ChatViewer,
  ContextItem,
  FileAttachment,
  ImageAttachment,
  PdfAttachment,
  ImageMediaType,
  Locality,
  MessageAudience,
  MessageMeta,
  MessagePart,
  QueuedTurn,
  StoredMessage,
} from './types.ts';

/**
 * Provider-neutral transcripts. One `<id>.meta.json`, one `<id>.jsonl`
 * (one message per line), and one `<id>.activity.jsonl` (safe activity
 * receipts) per chat, all mode 0600 inside the 0700 data dir.
 */

const MAX_CHAT_TITLE_CHARS = 200;

/**
 * What a provider may see of a chat. A local model gets all of it, because it stays on this Mac.
 * A cloud model gets what was said to it, plus the first `upTo` messages if you agreed to share
 * them. The rest stays away from it: replies can quote private notes, and no filter can redact
 * what you typed. Anything unlabeled counts as local.
 */
export function transcriptFor(messages: StoredMessage[], viewer: ChatViewer, upTo = 0): StoredMessage[] {
  if (viewer.locality === 'local') return messages;

  const audienceForMessage = audienceLookup(messages);
  return messages.filter((message, messageIndex) => {
    const messageAudience = audienceForMessage(message);
    return messageIndex < upTo || (messageAudience.locality === 'cloud' && messageAudience.provider === viewer.id);
  });
}

/** Who each message was for. Your older messages carry no labels, but the reply in the same turn does. */
export function audienceLookup(messages: StoredMessage[]): (message: StoredMessage) => MessageAudience {
  const repliesByTurnId = new Map(
    messages.filter((message) => message.role === 'assistant').map((message) => [message.meta?.turnId, message.meta]),
  );

  return (message) => {
    const assistantReply = repliesByTurnId.get(message.meta?.turnId);
    const locality = message.meta?.locality ?? assistantReply?.locality;
    const provider = message.meta?.provider ?? assistantReply?.provider;
    return { ...(locality ? { locality } : {}), ...(provider ? { provider } : {}) };
  };
}

export const MAX_CHAT_INSTRUCTIONS = 4000;

export function isChatId(id: string): boolean {
  return isLowercaseUuid(id);
}

/** One saved activity line, or null for a blank, torn (a crash mid-write) or foreign one. */
function parseActivity(line: string): BridgeEvent | null {
  if (line.trim() === '') return null;

  try {
    const event = JSON.parse(line) as BridgeEvent;
    return isStoredEvent(event) ? event : null;
  } catch {
    return null;
  }
}

function isStoredEvent(event: Partial<Record<keyof BridgeEvent, unknown>>): boolean {
  return (
    typeof event.type === 'string' &&
    typeof event.ts === 'number' &&
    typeof event.seq === 'number' &&
    typeof event.epoch === 'string' &&
    isRecord(event.data)
  );
}

export class ChatStore {
  readonly dir: string;
  #metaCache = new Map<string, ChatMeta>();
  /** Serializes append-only activity writes, so reopening cannot see half an event. */
  #activityWrites = new Map<string, Promise<void>>();
  /** Stops a queued final event from recreating an activity file after chat deletion. */
  #activityDeleting = new Set<string>();

  constructor(directory: string) {
    this.dir = directory;
  }

  #metaPath(id: string): string {
    if (!isChatId(id)) throw new Error('invalid chat id');

    return join(this.dir, `${id}.meta.json`);
  }

  #messagesPath(id: string): string {
    if (!isChatId(id)) throw new Error('invalid chat id');

    return join(this.dir, `${id}.jsonl`);
  }

  #activityPath(id: string): string {
    if (!isChatId(id)) throw new Error('invalid chat id');

    return join(this.dir, `${id}.activity.jsonl`);
  }

  async create(title?: string, id: string = randomUUID()): Promise<ChatMeta> {
    this.#activityDeleting.delete(id);
    const now = Date.now();
    const meta: ChatMeta = {
      id,
      title: (title ?? '').trim().slice(0, MAX_CHAT_TITLE_CHARS) || 'New chat',
      createdAt: now,
      updatedAt: now,
    };
    await writeFileAtomic(this.#metaPath(meta.id), `${JSON.stringify(meta, null, 2)}\n`);
    this.#metaCache.set(meta.id, meta);
    return meta;
  }

  /** A chat with a fixed id, created the first time. */
  async ensure(id: string, title: string): Promise<ChatMeta> {
    return (await this.get(id)) ?? this.create(title, id);
  }

  async get(id: string): Promise<ChatMeta | null> {
    if (!isChatId(id)) return null;

    const cached = this.#metaCache.get(id);
    if (cached) return cached;

    try {
      const meta = JSON.parse(await readFile(this.#metaPath(id), 'utf8')) as ChatMeta;
      this.#metaCache.set(id, meta);
      return meta;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;

      throw error;
    }
  }

  async list(): Promise<ChatMeta[]> {
    const fileNames = await readdir(this.dir);
    const chats: ChatMeta[] = [];

    for (const fileName of fileNames) {
      const metadataFileMatch = METADATA_FILE_NAME.exec(fileName);
      if (!metadataFileMatch || !metadataFileMatch[1] || !isChatId(metadataFileMatch[1])) continue;

      const chatMetadata = await this.get(metadataFileMatch[1]);
      if (chatMetadata) chats.push(chatMetadata);
    }

    return chats.sort((firstChat, secondChat) => secondChat.updatedAt - firstChat.updatedAt);
  }

  /** Its transcript and activity receipts, for good. */
  async remove(id: string): Promise<void> {
    this.#activityDeleting.add(id);
    this.#metaCache.delete(id);
    // A final streamed event may have queued its durable write just before deletion. Finish it
    // before removing the file so it cannot recreate an activity journal after this chat is gone.
    await this.#activityWrites.get(id)?.catch(() => undefined);
    this.#activityWrites.delete(id);
    await Promise.all([
      rm(this.#messagesPath(id), { force: true }),
      rm(this.#activityPath(id), { force: true }),
      rm(this.#metaPath(id), { force: true }),
    ]);
  }

  async update(id: string, patch: Partial<Omit<ChatMeta, 'id' | 'createdAt'>>): Promise<ChatMeta> {
    const meta = await this.get(id);
    if (!meta) throw new Error('chat not found');

    const updatedMetadata: ChatMeta = {
      ...meta,
      ...patch,
      id: meta.id,
      createdAt: meta.createdAt,
      updatedAt: Date.now(),
    };
    await writeFileAtomic(this.#metaPath(id), `${JSON.stringify(updatedMetadata, null, 2)}\n`);
    this.#metaCache.set(id, updatedMetadata);
    return updatedMetadata;
  }

  async append(id: string, message: Omit<StoredMessage, 'id' | 'ts'>): Promise<StoredMessage> {
    const stored: StoredMessage = { id: randomUUID(), ts: Date.now(), ...message };
    await appendFile(this.#messagesPath(id), `${JSON.stringify(stored)}\n`, { mode: 0o600 });
    await this.update(id, {});
    return stored;
  }

  async messages(id: string): Promise<StoredMessage[]> {
    return readJournal(this.#messagesPath(id), (line) => {
      try {
        return JSON.parse(line) as StoredMessage;
      } catch {
        return null;
      } // Torn line after a crash.
    });
  }

  /**
   * Activity is a durable receipt for the visible work card: tools, change cards and its final
   * state. Streaming prose and provider reasoning deliberately remain out of it: prose already
   * lives in messages, and raw reasoning is not chat history.
   */
  async appendActivity(id: string, event: BridgeEvent): Promise<void> {
    if (this.#activityDeleting.has(id)) return;

    const previous = this.#activityWrites.get(id) ?? Promise.resolve();
    const write = previous
      .catch(() => undefined)
      .then(async () => {
        if (this.#activityDeleting.has(id)) return;

        await appendFile(this.#activityPath(id), `${JSON.stringify(event)}\n`, { mode: 0o600 });
      });
    this.#activityWrites.set(id, write);

    try {
      await write;
    } finally {
      if (this.#activityWrites.get(id) === write) this.#activityWrites.delete(id);
    }
  }

  /** Activity survives closing Logseq or the bridge, and is replayed with the saved transcript. */
  async activities(id: string): Promise<BridgeEvent[]> {
    // Include events that were appended synchronously to the log just before this read started.
    await this.#activityWrites.get(id)?.catch(() => undefined);

    return readJournal(this.#activityPath(id), parseActivity);
  }
}

/** A message as you'd read it, which for an @ai request isn't the prompt the model got. */
export function shownText(message: StoredMessage): string {
  if (message.meta?.display !== undefined) return message.meta.display;

  return message.parts
    .map((part) => {
      if (part.type === 'text') return part.text;
      if (part.type === 'file') return `\n\n[Attached file: ${JSON.stringify(part.name)}]`;
      if (part.type === 'pdf') return `\n\n[Attached PDF: ${JSON.stringify(part.name)}]`;
      if (part.type === 'image') return `\n\n[Attached image: ${JSON.stringify(part.name)}]`;

      return '';
    })
    .join('');
}

export function messageText(message: StoredMessage): string {
  return message.parts
    .map((part) => {
      if (part.type === 'text') return part.text;

      // The file is intentional user input, but delimit it so the model can distinguish it from
      // the prompt around it. JSON.stringify keeps an unusual file name on one safe label line.
      if (part.type === 'file') {
        return `\n\n[Attached file: ${JSON.stringify(part.name)}]\n${part.text}\n[End attached file]`;
      }

      // Vision-capable providers receive the bytes separately. The label also makes the image
      // understandable to a provider that only supports text.
      if (part.type === 'pdf') return `\n\n[Attached PDF: ${JSON.stringify(part.name)}]`;
      if (part.type === 'image') return `\n\n[Attached image: ${JSON.stringify(part.name)}]`;

      return '';
    })
    .join('');
}

export function messageMedia(message: StoredMessage): (ImageAttachment | PdfAttachment)[] {
  return message.parts.filter((part) => part.type === 'image' || part.type === 'pdf');
}

/** Images from a message, in their original order. Only user messages can contain them. */
export function messageImages(message: StoredMessage): ImageAttachment[] {
  return message.parts.filter((part): part is ImageAttachment => part.type === 'image');
}

/** Stream journals so a long chat need not fit into a single JavaScript string. */
async function readJournal<T>(path: string, parse: (line: string) => T | null): Promise<T[]> {
  const stream = createReadStream(path);
  const result: T[] = [];

  try {
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      if (!line.trim()) continue;

      const value = parse(line);
      if (value !== null) result.push(value);
    }

    return result;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];

    throw error;
  } finally {
    stream.destroy();
  }
}
