import type { Locality } from '../policy/privacy-policy.ts';
import type { RagSource } from '../rag/rag-chunker.ts';
import type { AutoApprove } from './bridge-settings.ts';

/**
 * Chats as the Bridge stores them and serves them to the panel (`GET /v1/chats/:id`). The Bridge's
 * chat store owns these records; the panel reads them through this one definition.
 */

export const IMAGE_MEDIA_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
export type ImageMediaType = (typeof IMAGE_MEDIA_TYPES)[number];

/** A text file the user deliberately attached to a chat message. */
export type FileAttachment = { type: 'file'; name: string; text: string };
/** Image bytes are base64 without a data-URL prefix, so the bridge can validate and route them. */
export type ImageAttachment = { type: 'image'; name: string; mediaType: ImageMediaType; data: string };
export type PdfAttachment = { type: 'pdf'; name: string; data: string };
export type ChatAttachment = FileAttachment | ImageAttachment | PdfAttachment;

/** A page or block intentionally attached from the panel's context picker. */
export type ContextItem = {
  source?: 'main' | 'sidebar' | 'pin';
  uuid: string;
  metadata: boolean;
  text: boolean;
};

export type MessagePart =
  | { type: 'text'; text: string }
  | ChatAttachment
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
  /** Which parts of each attached page/block were requested by the user. */
  contextItems?: ContextItem[];
  /** Sources the local RAG layer actually supplied for this user turn. */
  ragSources?: RagSource[];
  /** Web search was on for this message. */
  web?: boolean;
  /** What to show for a message whose text is a prompt built for the model, such as an @ai request. */
  display?: string;
  /** Claude really answered in fast mode, which is more than asking for it. */
  fast?: boolean;
  /** Came from a read-only @ai answer in your notes. */
  mode?: 'worker';
};

export type StoredMessage = {
  id: string;
  role: 'user' | 'assistant';
  ts: number;
  parts: MessagePart[];
  meta?: MessageMeta;
};

export type ChatViewer = { id: string; locality: Locality };
export type MessageAudience = { locality?: Locality; provider?: string };

/** How long a chat gets before Claude summarizes it. Claude Code takes "auto" (no flag here) or 100k to 1M. */
export const COMPACT_SIZES = ['200k', '500k', '1M'] as const;

/** Claude's settings for one chat. */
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

/** A request waiting for the reply before it. */
export type QueuedTurn = {
  /** Also becomes the turn id once this request starts. */
  id: string;
  queuedAt: number;
  text: string;
  /** Deliberate user files/images waiting with this request. */
  attachments?: ChatAttachment[];
  providerId: string;
  model?: string;
  effort: string;
  contextUuids: string[];
  contextItems?: ContextItem[];
  retrieved?: { uuid: string; ordinal: number }[];
  web?: boolean;
  options?: ChatOptions;
  mode?: 'worker';
  display?: string;
};

/** What you decided about sharing this chat with one provider, in messages from the start. */
export type ChatShare = {
  /** You were asked when the chat had this many messages. */
  asked: number;
  /** The provider may see this many, whoever they were written for. */
  upTo: number;
};

/** The Codex CLI session a chat continues. */
export type CodexSession = {
  id: string;
  /** The picked model. Another one starts a new session. */
  model: string;
  /** Codex's token counts for the whole session so far. */
  usage?: Record<string, number>;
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
  /** Every session this chat has had, written before claude starts, so deleting the chat leaves none. */
  claudeSessions?: string[];
  codexSession?: CodexSession | undefined;
  /** Every Codex session this chat has had, so deleting the chat leaves none. */
  codexSessions?: string[];
  /** UUIDs of blocks/pages the AI created in this chat (for autoApply "own"). */
  aiCreated?: string[];
  /** Per provider id. */
  shares?: Record<string, ChatShare>;
  options?: ChatOptions;
  /** Requests that have been accepted but have not started yet. */
  queue?: QueuedTurn[];
  /** The page this chat was saved to, and how many messages are on it. */
  saved?: { page: string; upTo: number };
};
