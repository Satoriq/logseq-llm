import type { ToolApprovalPort } from '../../../../core/src/tools/tool-runner.ts';
import type { WorkLimits } from '../../../../core/src/contracts/work-limits.ts';
import type { ContentReview } from '../../approvals/content-review/index.ts';
import type { AuditLog } from '../../observability/audit-log/index.ts';
import type { ChatAttachment, ChatOptions, ChatStore, ContextItem } from '../chat-store/index.ts';
import type { Effort, Provider, TurnMode } from '../../providers/provider-types.ts';
import type { NoteSources } from '../../rag/note-sources.ts';
import type { EventLog } from '../chat-event-log/index.ts';
import type { TraceLog, TurnTraceRecorder } from '../../observability/turn-traces/index.ts';

export type StartTurnInput = {
  text: string;
  /** Files and images deliberately attached to this user message. */
  attachments?: ChatAttachment[];
  providerId: string;
  model?: string;
  effort: Effort;
  /** UUIDs of the current page / selected blocks. Only ids: the bridge reads content itself. */
  contextUuids: string[];
  /** Requested metadata/text view for panel context. Older clients send only contextUuids. */
  contextItems?: ContextItem[];
  /**
   * Notes the panel's browser index found for this message (block UUID and
   * matched fragment). The Bridge keeps no index: it re-renders these through
   * the model's privacy view and the banned-words review.
   */
  retrieved?: { uuid: string; ordinal: number }[];
  /** Web search on for this message. Refused for providers that can't search. */
  web?: boolean;
  mode?: TurnMode;
  options?: ChatOptions;
  /** What to show for this message, when its text is a prompt built for the model. */
  display?: string;
};

export type ApiWatchdog = {
  startedAt: number;
  deadlineAt: number;
  warningTimer: ReturnType<typeof setTimeout>;
  deadlineTimer: ReturnType<typeof setTimeout>;
  warned: boolean;
  continued: boolean;
  timedOut: boolean;
};

export type ActiveTurn = {
  toolChars?: number;
  turnId: string;
  controller: AbortController;
  startedAt: number;
  done?: Promise<void>;
};
export type PreparedTurn = {
  limits: WorkLimits;
  contextWindowTokens?: number;
  provider: Provider;
  modelId: string;
  web: boolean;
  options: ChatOptions;
};
/** Everything one reply needs while it runs. */
export type RunningTurn = PreparedTurn & {
  chatId: string;
  turnId: string;
  effort: Effort;
  mode: TurnMode | undefined;
  active: ActiveTurn;
  events: EventLog;
  trace: TurnTraceRecorder;
};
export type QueuedDone = { resolve: () => void; done: Promise<void> };

export type StartedTurn = {
  turnId: string;
  done: Promise<void>;
  /** False when the request began straight away. */
  queued: boolean;
  /** One-based place after the active reply. Zero means it began straight away. */
  queuePosition: number;
};

export type TurnRunnerOptions = {
  approvals?: ToolApprovalPort;
  store: ChatStore;
  providers: Provider[];
  audit: AuditLog;
  epoch: string;
  onSettled?: (chatId: string) => void;
  runDir?: string;
  /** Reads the configurable safety limit for paid API-key provider turns. */
  limits?: () => Promise<WorkLimits>;
  apiTimeoutMs?: () => Promise<number>;
  /** Renders the notes the panel found, before a provider receives the latest message. */
  notes?: Pick<NoteSources, 'render'>;
  /** The global banned-words check on found notes. */
  review?: ContentReview;
  /** Content-free timing and usage receipts kept outside the chat transcript. */
  traces?: TraceLog;
};
