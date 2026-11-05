import { randomUUID } from 'node:crypto';
import { appendFile, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFileAtomic } from '../config.ts';
import type { AutoApprove } from '../settings.ts';

/**
 * Provider-neutral transcripts. One `<id>.meta.json` plus one `<id>.jsonl`
 * (one message per line) per chat, all mode 0600 inside the 0700 data dir.
 */

export type Locality = 'local' | 'cloud';

export type MessagePart =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; id: string; name: string; args: unknown }
  | { type: 'tool_result'; id: string; content: string; isError?: boolean };

export type MessageMeta = {
  provider?: string;
  model?: string;
  effort?: string;
  locality?: Locality;
  turnId?: string;
  stopReason?: string;
  /** UUIDs whose content went to the model in this message (filled from step 1b). */
  sentUuids?: string[];
  /** Context the user attached (UUIDs only). */
  contextUuids?: string[];
  /** Web search was on for this message. */
  web?: boolean;
  /** What to show for a message whose text is a prompt built for the model, such as an @ai request. */
  display?: string;
  /** Claude really answered in fast mode, which is more than asking for it. */
  fast?: boolean;
  /** Came from the voice helper, or from an @ai request in your notes. */
  mode?: 'voice' | 'worker';
};

export type StoredMessage = {
  id: string;
  role: 'user' | 'assistant';
  ts: number;
  parts: MessagePart[];
  meta?: MessageMeta;
};

/**
 * What a provider may see of a chat. A local model gets all of it, because it stays on this Mac.
 * A cloud model gets what was said to it, plus the first `upTo` messages if you agreed to share
 * them. The rest stays away from it: replies can quote private notes, and no filter can redact
 * what you typed. Anything unlabeled counts as local.
 */
export function transcriptFor(messages: StoredMessage[], viewer: { id: string; locality: Locality }, upTo = 0): StoredMessage[] {
  if (viewer.locality === 'local') return messages;
  const sentTo = audience(messages);
  return messages.filter((m, i) => {
    const to = sentTo(m);
    return i < upTo || (to.locality === 'cloud' && to.provider === viewer.id);
  });
}

/** Who each message was for. Your older messages carry no labels, but the reply in the same turn does. */
export function audience(messages: StoredMessage[]): (m: StoredMessage) => { locality?: Locality; provider?: string } {
  const replies = new Map(messages.filter((m) => m.role === 'assistant').map((m) => [m.meta?.turnId, m.meta]));
  return (m) => {
    const reply = replies.get(m.meta?.turnId);
    const locality = m.meta?.locality ?? reply?.locality;
    const provider = m.meta?.provider ?? reply?.provider;
    return { ...(locality ? { locality } : {}), ...(provider ? { provider } : {}) };
  };
}

/** How long a chat gets before Claude summarizes it. Claude Code takes "auto" (no flag here) or 100k to 1M. */
export const COMPACT_SIZES = ['200k', '500k', '1M'] as const;
export const MAX_CHAT_INSTRUCTIONS = 4000;

/**
 * Claude's settings for one chat. These are all it gets to choose: its tools and permissions stay
 * as the bridge sets them, so it can only reach your notes through the bridge.
 */
export type ChatOptions = {
  /** Another Claude model, for when the chosen one is overloaded. */
  fallback?: string;
  compact?: (typeof COMPACT_SIZES)[number];
  /** Added after the built-in rules, for this chat only. */
  instructions?: string;
  /** Remembered with the chat. Each message still asks for it itself. */
  web?: boolean;
  /** Claude Code's fast mode, for Opus only. It's paid from usage credits, never from the plan. */
  fast?: boolean;
  /** This chat's own Auto-approve boxes, in place of the ones in the settings. */
  auto?: AutoApprove;
};

/** What you decided about sharing this chat with one provider, in messages from the start. */
export type ChatShare = {
  /** You were asked when the chat had this many messages. */
  asked: number;
  /** The provider may see this many, whoever they were written for. */
  upTo: number;
};

export type ChatMeta = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  provider?: string;
  model?: string;
  effort?: string;
  /** claude -p session id (`--session-id` on the first turn, `--resume` afterwards). */
  claudeSessionId?: string;
  /** UUIDs of blocks/pages the AI created in this chat (for autoApply "own"). */
  aiCreated?: string[];
  /** Per provider id. */
  shares?: Record<string, ChatShare>;
  options?: ChatOptions;
  /** The page this chat was saved to, and how many messages are on it. */
  saved?: { page: string; upTo: number };
};

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isChatId(id: string): boolean {
  return ID_RE.test(id);
}

export class ChatStore {
  readonly dir: string;
  #metaCache = new Map<string, ChatMeta>();

  constructor(dir: string) {
    this.dir = dir;
  }

  #metaPath(id: string): string {
    if (!isChatId(id)) throw new Error('invalid chat id');
    return join(this.dir, `${id}.meta.json`);
  }

  #messagesPath(id: string): string {
    if (!isChatId(id)) throw new Error('invalid chat id');
    return join(this.dir, `${id}.jsonl`);
  }

  async create(title?: string, id: string = randomUUID()): Promise<ChatMeta> {
    const now = Date.now();
    const meta: ChatMeta = {
      id,
      title: (title ?? '').trim().slice(0, 200) || 'New chat',
      createdAt: now,
      updatedAt: now,
    };
    await writeFileAtomic(this.#metaPath(meta.id), JSON.stringify(meta, null, 2) + '\n');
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
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw err;
    }
  }

  async list(): Promise<ChatMeta[]> {
    const names = await readdir(this.dir);
    const out: ChatMeta[] = [];
    for (const name of names) {
      const m = /^(.+)\.meta\.json$/.exec(name);
      if (!m || !m[1] || !isChatId(m[1])) continue;
      const meta = await this.get(m[1]);
      if (meta) out.push(meta);
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async update(id: string, patch: Partial<Omit<ChatMeta, 'id' | 'createdAt'>>): Promise<ChatMeta> {
    const meta = await this.get(id);
    if (!meta) throw new Error('chat not found');
    const next: ChatMeta = { ...meta, ...patch, id: meta.id, createdAt: meta.createdAt, updatedAt: Date.now() };
    await writeFileAtomic(this.#metaPath(id), JSON.stringify(next, null, 2) + '\n');
    this.#metaCache.set(id, next);
    return next;
  }

  async append(id: string, message: Omit<StoredMessage, 'id' | 'ts'>): Promise<StoredMessage> {
    const stored: StoredMessage = { id: randomUUID(), ts: Date.now(), ...message };
    await appendFile(this.#messagesPath(id), JSON.stringify(stored) + '\n', { mode: 0o600 });
    await this.update(id, {});
    return stored;
  }

  async messages(id: string): Promise<StoredMessage[]> {
    let text: string;
    try {
      text = await readFile(this.#messagesPath(id), 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
    const out: StoredMessage[] = [];
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      try {
        out.push(JSON.parse(line) as StoredMessage);
      } catch {
        // Skip a torn last line (e.g. after a crash mid-write).
      }
    }
    return out;
  }
}

/** Concatenates the text parts of a message. */
/** A message as you'd read it, which for an @ai request isn't the prompt the model got. */
export function shownText(m: StoredMessage): string {
  return m.meta?.display ?? messageText(m);
}

export function messageText(m: StoredMessage): string {
  return m.parts
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('');
}
