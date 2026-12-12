/** Shapes shared with the bridge's HTTP API (see bridge/src/http/bridge-http-server.ts). */
import type { Effort as SharedEffort, ModelInfo as SharedModelInfo } from '../../../core/src/contracts/provider.ts';
import type { ApprovalView as SharedApprovalView } from '../../../core/src/contracts/approval.ts';

export type Effort = SharedEffort;
export type Locality = 'local' | 'cloud';
export type RagSource = { uuid: string; label: string };
/** Safe facts about the fixed local bridge launcher; it never exposes commands or paths. */
export type BridgeAgentStatus = {
  supported: boolean;
  installed: boolean;
  loaded: boolean;
  state: string | null;
  pid: number | null;
  lastExit: string | null;
  bridgeHealthy: boolean;
};
/** Result of a visible, fixed bridge-launcher action. */
export type BridgeAgentAction = { status: BridgeAgentStatus; scheduled: boolean; message: string };
/** How much safe agent activity a chat shows by default. Raw reasoning is never exposed. */
export type ActivityDetail = 'summary' | 'detailed';
/** Panel commands that can be rebound in the plugin settings. */
export type KeyAction = 'newChat' | 'prevTab' | 'nextTab' | 'closeTab';
/** Per-panel colours and typography, with separate overrides for Logseq light and dark themes. */
export type Appearance = { fontFamily: string; fontSize: number; lightBackground: string; lightText: string; darkBackground: string; darkText: string };

export type ModelInfo = SharedModelInfo;
export type ProviderInfo = { id: string; label: string; locality: Locality; models: ModelInfo[]; webSearch?: boolean; imageInput?: boolean; consult?: boolean; /** Keeps a session it can compress (Claude). */ compact?: boolean };

export type ChatMeta = { saved?: { page: string; upTo: number }; id: string; title: string; createdAt: number; updatedAt: number; provider?: string; model?: string; effort?: string; options?: ChatOptions };

export type ImageMediaType = 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
export type FileAttachment = { type: 'file'; name: string; text: string };
export type ImageAttachment = { type: 'image'; name: string; mediaType: ImageMediaType; data: string };
export type ChatAttachment = FileAttachment | ImageAttachment;

/** One page or block deliberately attached to a message as Logseq context. */
export type ContextItem = {
  uuid: string;
  /** Page/block name, properties, tags and timestamps. */
  metadata: boolean;
  /** Its visible outline/text. */
  text: boolean;
};

/** Per-panel controls for the main route and Logseq's native right sidebar. */
export type ContextPreferences = {
  leftMetadata: boolean;
  leftText: boolean;
  rightMetadata: boolean;
  rightText: boolean;
  rightCollapsed: boolean;
};

/** A page Logseq currently renders in its native right sidebar. */
export type SidebarPage = { uuid: string; title: string; collapsed: boolean };

export type MessagePart =
  | { type: 'text'; text: string }
  | ChatAttachment
  | { type: 'tool_call'; id: string; name: string; args: unknown }
  | { type: 'tool_result'; id: string; content: string; isError?: boolean };

export type StoredMessage = {
  id: string;
  role: 'user' | 'assistant';
  ts: number;
  parts: MessagePart[];
  meta?: {
    provider?: string;
    model?: string;
    effort?: string;
    locality?: Locality;
    turnId?: string;
    stopReason?: string;
    contextUuids?: string[];
    contextItems?: ContextItem[];
    ragSources?: RagSource[];
    fast?: boolean;
    display?: string;
  };
};

export type BridgeEvent = {
  seq: number;
  epoch: string;
  type: string;
  ts: number;
  turnId?: string;
  data: Record<string, unknown>;
};

/** Numeric-only usage reported for one model call. No prompts, outputs, or note text travel here. */
export type TraceTokenUsage = {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
};

/** Numeric facts about one trace step, used by the turn inspector's context bar and timeline. */
export type TraceCounts = {
  candidates?: number;
  sources?: number;
  chunks?: number;
  dimensions?: number;
  contextTokens?: number;
  contextWindowTokens?: number;
  hidden?: number;
};

export type TurnTraceStep = {
  id: string;
  kind: 'retrieval' | 'model' | 'tool' | 'approval';
  operation: string;
  status: 'running' | 'ok' | 'error' | 'cancelled' | 'rejected' | 'skipped';
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  ttftMs?: number;
  provider?: string;
  model?: string;
  usage?: TraceTokenUsage;
  counts?: TraceCounts;
  /** A compact code only, never a provider exception or copied note text. */
  error?: string;
};

/** A content-free, durable receipt for one chat turn. */
export type TurnTrace = {
  version: 1;
  chatId: string;
  turnId: string;
  provider: string;
  model: string;
  locality: 'local' | 'cloud';
  effort: string;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  outcome?: string;
  steps: TurnTraceStep[];
};

/** A write waiting for Apply/Reject (see the shared approval contract). */
export type ApprovalView = SharedApprovalView;

/** Claude's settings for one chat (see bridge/src/chats/chat-store.ts). */
export type ChatOptions = { fallback?: string; compact?: '200k' | '500k' | '1M'; instructions?: string; web?: boolean; fast?: boolean; auto?: AutoApprove };

/** A request accepted by the bridge but still waiting for an earlier reply in this chat. */
export type QueuedTurn = {
  id: string;
  queuedAt: number;
  text: string;
  attachments?: ChatAttachment[];
  providerId: string;
  model?: string;
  effort: string;
  contextUuids: string[];
  contextItems?: ContextItem[];
  web?: boolean;
  options?: ChatOptions;
  mode?: 'worker';
  display?: string;
};

/** Which changes skip the card, for the graph the bridge uses (see bridge/src/configuration/bridge-settings.ts). */
export type AutoApprove = { writes: boolean; edits: boolean; deletes: boolean };
/** A provider and one of its models: who a local model may ask. */
export type ModelChoice = { provider: string; model: string };
/** Who may read what matches (see bridge/src/policy/privacy-levels.ts). */
export type PrivacyLevel = 'local' | 'cloud' | 'none';
export type PrivacyLists = Record<PrivacyLevel, string[]>;

/** Claude Code's own sandbox settings, by their names there. */
export type SandboxChoice = { enabled: boolean; failIfUnavailable: boolean; allowUnsandboxedCommands: boolean; autoAllowBashIfSandboxed: boolean };
/** Deliberately powerful raw query/tree access. It is off unless you explicitly enable it for this graph. */
export type AdvancedGraphTools = { enabled: boolean; localOnly: boolean };

export type SettingsState = {
  /** `rules`: the Bridge's older single list; `syncedGraphs`: graphs whose lists came from the panel. */
  privacy?: { rules: PrivacyLists; fixed: number; writeGraphs: string[]; syncedGraphs?: string[] };
  sandbox?: SandboxChoice;
  graph: string | null;
  writable: boolean;
  autoApprove: AutoApprove;
  advancedGraphTools?: AdvancedGraphTools;
  /** The global banned-words list: words, phrases or /regex/, checked in everything any model is given. */
  bannedWords?: string[];
  /** Safety deadline for API-key provider turns only, in whole minutes. */
  apiTimeoutMinutes?: number;
  consult?: ModelChoice | null;
  worker?: ModelChoice | null;
  workerAuto?: AutoApprove;
  workerWeb?: boolean;
  /** Words of the AI Memory page sent with each message; 0 sends none. Absent from older Bridges. */
  memoryWords?: number;
  /** Which Codex the Bridge runs, and what it found. Absent from older Bridges. */
  codex?: CodexStatus;
};

/** An API provider on the settings page: whether it has a key, and where to get one. */
export type ApiKeyStatus = { id: string; label: string; keysPage: string; set: boolean };

/** Where the Bridge takes Codex from: the ChatGPT extension's own copy, or a standalone CLI. */
export type CodexSource = 'extension' | 'cli';

export type CodexStatus = {
  /** In use: the one you picked, or the one the Bridge found first while you never picked. */
  source: CodexSource;
  picked: boolean;
  /** Null when the chosen source isn't installed. */
  path: string | null;
  extension: { path: string; version?: string } | null;
  cli: { path: string; configured?: boolean } | null;
  /** Commands that install the standalone CLI, best first. Shown to copy, never run. */
  install: string[];
};

/** A migration-era @ai Inbox request from your notes. New @ai answers are written directly below the note. */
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
export type Prefs = {
  provider: string;
  model: string;
  /** What a new chat starts at, when its model offers it. */
  effort?: Effort;
  activityDetail: ActivityDetail;
  appearance: Appearance;
  chatId?: string | null;
  /** Kept only to migrate the former single current-page toggle. */
  includePage?: boolean;
  context: ContextPreferences;
  options?: ChatOptions;
  layout?: string;
  keys?: Partial<Record<KeyAction, string>>;
  inboxClosed?: boolean;
};

/** Your own instructions for the AI, kept by the bridge. `rules` are the built-in ones in force, which you can edit. */
export type InstructionsState = { text: string; updatedAt: number | null; maxChars: number; builtIn: string; rules: string; rulesEdited: boolean; maxRules: number; memoryPage?: string | null };

export type ApiTimeoutWarning = { turnId: string; elapsedMs: number; remainingMs: number; timeoutMs: number };

export type ChatState = {
  chat: ChatMeta;
  messages: StoredMessage[];
  /** Durable tool/change receipt for prior turns. Response prose remains in messages. */
  activity?: BridgeEvent[];
  busy: boolean;
  queue: QueuedTurn[];
  lastSeq: number;
  epoch: string;
  approvals?: ApprovalView[];
  /** A late-opening panel needs this because it may have missed the warning event. */
  timeoutWarning?: ApiTimeoutWarning;
};

/** What the panel needs from Logseq (real implementation in app/plugin-entry.ts, a fake in tests). */
export type EditorPort = {
  openPage: (title: string) => void;
  openBlock: (uuid: string) => void;
  /** SDK-only operation used after a bridge-side reviewed rename card. */
  renamePage: (oldTitle: string, newTitle: string, expectedPageUuid: string) => Promise<void>;
  openExternal: (url: string) => void;
  /** Logseq's settings page for this plugin. */
  openPluginSettings: () => void;
  /** What the main view shows: a page, or a block you zoomed into. */
  currentPage: () => Promise<{ uuid: string; title: string; kind: 'page' | 'block' } | null>;
  /** Pages currently open in Logseq's native right sidebar. */
  rightSidebarPages: () => Promise<SidebarPage[]>;
};

export type PanelSide = 'right' | 'left' | 'top' | 'bottom';
