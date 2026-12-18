/** Shapes shared with the bridge's HTTP API (see bridge/src/http/bridge-http-server.ts). */
import type { Effort as SharedEffort, ModelInfo as SharedModelInfo } from '../../../core/src/contracts/provider.ts';
import type { ApprovalView as SharedApprovalView } from '../../../core/src/contracts/approval.ts';
import type { BridgeEvent } from '../../../core/src/contracts/bridge-events.ts';
import type {
  ChatMeta as StoredChatMeta,
  ChatOptions,
  QueuedTurn,
  StoredMessage,
} from '../../../core/src/contracts/chat-records.ts';
import type {
  AutoApprove,
  ModelChoice,
  SandboxChoice,
  AdvancedGraphTools,
} from '../../../core/src/contracts/bridge-settings.ts';
import type { CodexStatus } from '../../../core/src/contracts/bridge-api.ts';
import type { Job as StoredJob } from '../../../core/src/contracts/inbox-jobs.ts';
import type { Locality } from '../../../core/src/policy/privacy-policy.ts';

export type {
  ChatAttachment,
  ChatOptions,
  ContextItem,
  FileAttachment,
  ImageAttachment,
  PdfAttachment,
  ImageMediaType,
  MessagePart,
  QueuedTurn,
  StoredMessage,
} from '../../../core/src/contracts/chat-records.ts';
export type {
  AdvancedGraphTools,
  AutoApprove,
  ModelChoice,
  SandboxChoice,
} from '../../../core/src/contracts/bridge-settings.ts';
export type { ApiKeyStatus, CodexSource, CodexStatus } from '../../../core/src/contracts/bridge-api.ts';
export type { Locality } from '../../../core/src/policy/privacy-policy.ts';

/** The chat fields the panel reads; the Bridge's record also keeps its sessions and shares. */
export type ChatMeta = Pick<
  StoredChatMeta,
  'id' | 'title' | 'createdAt' | 'updatedAt' | 'provider' | 'model' | 'effort' | 'options' | 'saved'
>;

export type { BridgeEvent, BridgeEventOf, RagSource } from '../../../core/src/contracts/bridge-events.ts';
export type {
  TraceCounts,
  TraceTokenUsage,
  TurnTrace,
  TurnTraceStep,
} from '../../../core/src/observability/turn-traces.ts';

export type Effort = SharedEffort;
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
/** Whether the Bridge can build the macOS "Logseq + Mic" launcher, and whether it exists. */
export type BridgeMicrophoneLauncherStatus = { supported: boolean; installed: boolean };
/** Where the launcher went in the Dock: Logseq's place, the end, already there, or untouched. */
export type BridgeMicrophoneLauncherResult = { dock: 'replaced' | 'added' | 'already' | 'skipped'; app: string };
/** How much safe agent activity a chat shows by default. Raw reasoning is never exposed. */
export type ActivityDetail = 'summary' | 'detailed';
/** Panel commands that can be rebound in the plugin settings. */
export type KeyAction = 'microphone' | 'newChat' | 'prevTab' | 'nextTab' | 'closeTab';
/** Per-panel colours and typography, with separate overrides for Logseq light and dark themes. */
export type Appearance = {
  fontFamily: string;
  fontSize: number;
  lightBackground: string;
  lightText: string;
  darkBackground: string;
  darkText: string;
};

export type ModelInfo = SharedModelInfo;
export type ProviderInfo = {
  executablePath?: string;
  resolvedExecutable?: string;
  catalogError?: string;
  id: string;
  label: string;
  locality: Locality;
  models: ModelInfo[];
  webSearch?: boolean;
  imageInput?: boolean;
  pdfInput?: boolean;
  consult?: boolean;
  /** Keeps a session it can compress (Claude). */ compact?: boolean;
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

/** A write waiting for Apply/Reject (see the shared approval contract). */
export type ApprovalView = SharedApprovalView;

/** Who may read what matches (see bridge/src/policy/privacy-levels.ts). */
export type PrivacyLevel = 'local' | 'cloud' | 'none';
export type PrivacyLists = Record<PrivacyLevel, string[]>;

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
  aiTagEnabled?: boolean;
  workerWeb?: boolean;
  /** Words of the AI Memory page sent with each message; 0 sends none. Absent from older Bridges. */
  memoryWords?: number;
  /** Memories from what you typed are saved without a card. Absent from older Bridges. */
  memoryAuto?: boolean;
  /** Which Codex the Bridge runs, and what it found. Absent from older Bridges. */
  codex?: CodexStatus;
};

/** The Inbox fields the panel reads. */
export type Job = Pick<
  StoredJob,
  'id' | 'block' | 'page' | 'text' | 'state' | 'chatId' | 'reply' | 'warnings' | 'card' | 'note'
>;

/** What a provider hasn't seen of a chat. `ask`: some of it is new since you last answered. */
export type ShareState = { ask: boolean; unseen: number; local: boolean };

/** Remembered between sessions. `chatId` is from before tabs; `layout` is the tabs and splits, as JSON. */
export type Prefs = {
  chatApprovalDefaults?: AutoApprove;
  provider: string;
  model: string;
  /** What a new chat starts at, when its model offers it. */
  effort?: Effort;
  showTurnInspector?: boolean;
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
export type InstructionsState = {
  text: string;
  updatedAt: number | null;
  maxChars: number;
  builtIn: string;
  rules: string;
  rulesEdited: boolean;
  maxRules: number;
  memoryPage?: string | null;
};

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

/** What the panel needs from Logseq (real implementation in app/logseq-editor-port.ts, a fake in tests). */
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
