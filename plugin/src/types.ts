import type { KeyAction } from './keys';

/** Shapes shared with the bridge's HTTP API (see bridge/src/http/server.ts). */

/** The one chat that holds cards from connected apps (same id as in bridge/src/mcp/clients.ts). */
export const APPS_CHAT_ID = '00000000-0000-4000-8000-0000000000a1';

/** The one chat that holds what you say to the voice helper (same id as in bridge/src/voice.ts). */
export const VOICE_CHAT_ID = '00000000-0000-4000-8000-0000000000a2';

/** Carries Inbox changes to the panel (same id as in bridge/src/worker.ts). */
export const INBOX_CHAT_ID = '00000000-0000-4000-8000-0000000000a3';

export type Effort = 'auto' | 'off' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type Locality = 'local' | 'cloud';

export type ModelInfo = { id: string; label: string; efforts: Effort[] };
export type ProviderInfo = { id: string; label: string; locality: Locality; models: ModelInfo[]; webSearch?: boolean; consult?: boolean };

export type ChatMeta = { id: string; title: string; createdAt: number; updatedAt: number; provider?: string; model?: string; effort?: string; options?: ChatOptions };

export type MessagePart =
  | { type: 'text'; text: string }
  | { type: 'tool_call'; id: string; name: string; args: unknown }
  | { type: 'tool_result'; id: string; content: string; isError?: boolean };

export type StoredMessage = {
  id: string;
  role: 'user' | 'assistant';
  ts: number;
  parts: MessagePart[];
  meta?: { provider?: string; model?: string; effort?: string; locality?: Locality; stopReason?: string; contextUuids?: string[]; fast?: boolean; display?: string };
};

export type BridgeEvent = {
  seq: number;
  epoch: string;
  type: string;
  ts: number;
  turnId?: string;
  data: Record<string, unknown>;
};

export type PreviewBody =
  | { kind: 'blocks'; text: string }
  | { kind: 'diff'; before: string; after: string }
  | { kind: 'diffs'; items: { before: string; after: string }[] }
  | { kind: 'remove'; text: string }
  | { kind: 'text'; text: string };

/** A write waiting for Apply/Reject (see bridge/src/approvals.ts). */
export type ApprovalView = {
  id: string;
  chatId: string;
  turnId: string;
  tool: string;
  title: string;
  target: string;
  body: PreviewBody;
  warnings: string[];
  createdAt: number;
  /** Applied without a click: autoApply, or "Apply all" earlier in this answer. */
  auto?: boolean;
  /** Edits/deletes applied without a click wait this long first, so you can Abort. */
  graceMs?: number;
  /** Its answer covers only this card, so "Apply all" isn't offered: a question for a cloud model, or anything spoken. */
  alwaysAsk?: boolean;
};

/** Claude's settings for one chat (see bridge/src/chats/store.ts). */
export type ChatOptions = { fallback?: string; compact?: '200k' | '500k' | '1M'; instructions?: string; web?: boolean; fast?: boolean; auto?: AutoApprove };

/** Which changes skip the card, for the graph the bridge uses (see bridge/src/settings.ts). */
export type AutoApprove = { writes: boolean; edits: boolean; deletes: boolean };
/** A provider and one of its models: who a local model may ask, and who answers your voice. */
export type ModelChoice = { provider: string; model: string };
export type SettingsState = { graph: string | null; writable: boolean; autoApprove: AutoApprove; consult?: ModelChoice | null; voice?: ModelChoice | null; worker?: ModelChoice | null; workerAuto?: AutoApprove; workerWeb?: boolean };

/** An @ai request from your notes (see bridge/src/worker.ts). */
export type Job = {
  id: string;
  block: string;
  page: string;
  text: string;
  state: 'backlog' | 'queued' | 'working' | 'draft' | 'applying' | 'failed';
  chatId?: string;
  reply?: string;
  warnings?: string[];
  /** A change waiting for your answer. */
  card?: ApprovalView;
  note?: string;
};

/** What a provider hasn't seen of a chat. `ask`: some of it is new since you last answered. */
export type ShareState = { ask: boolean; unseen: number; local: boolean };

/** Remembered between sessions. `chatId` is from before tabs; `layout` is the tabs and splits, as JSON. */
export type Prefs = { provider: string; model: string; chatId?: string; includePage?: boolean; options?: ChatOptions; layout?: string; keys?: Partial<Record<KeyAction, string>>; inboxClosed?: boolean };

/** Your own instructions for the AI, kept by the bridge. `rules` are the built-in ones in force, which you can edit. */
export type InstructionsState = { text: string; updatedAt: number | null; maxChars: number; builtIn: string; rules: string; rulesEdited: boolean; maxRules: number; memoryPage?: string | null };

export type ChatState = { chat: ChatMeta; messages: StoredMessage[]; busy: boolean; lastSeq: number; epoch: string; approvals?: ApprovalView[] };

/** What the panel needs from Logseq (real implementation in main.ts, a fake in tests). */
export type EditorPort = {
  openPage: (title: string) => void;
  openBlock: (uuid: string) => void;
  openExternal: (url: string) => void;
  /** Logseq's settings page for this plugin. */
  openPluginSettings: () => void;
  /** What the main view shows: a page, or a block you zoomed into. */
  currentPage: () => Promise<{ uuid: string; title: string; kind: 'page' | 'block' } | null>;
};

export type PanelSide = 'right' | 'left' | 'top' | 'bottom';
