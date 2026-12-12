import type { AuditLog } from '../../observability/audit-log/index.ts';
import type { ChatStore, Locality } from '../../chats/chat-store/index.ts';
import type { TurnRunner } from '../../chats/turn-runner/index.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { Policy } from '../../policy/privacy-policy/index.ts';
import type { Settings } from '../../configuration/bridge-settings/index.ts';
import type { ToolOutput } from '../../tools/tool-contracts/index.ts';
import type { GraphActions } from '../../tools/graph-write-tools/index.ts';
import type { Approvals } from '../../approvals/approval-queue/index.ts';

export type JobState = 'backlog' | 'queued' | 'working' | 'draft' | 'applying' | 'applied' | 'rejected' | 'failed';

export type Job = {
  id: string;
  /** The block and its text: an unchanged request isn't answered twice. */
  key: string;
  block: string;
  page: string;
  text: string;
  comment: boolean;
  /** The block or page around it, for the model. Ids only. */
  context: string[];
  /** What the panel's note index found for the question. Ids only; re-read when answering. */
  found?: { uuid: string; ordinal: number }[];
  /** New requests answer directly in the note. Missing means a pre-direct-reply Inbox item. */
  flow?: 'reply';
  state: JobState;
  createdAt: number;
  updatedAt: number;
  chatId?: string;
  reply?: string;
  warnings?: string[];
  /** Kept only to display Inbox items made by older bridge versions. */
  card?: Record<string, unknown>;
  /** Why it stopped, or why it's waiting. */
  note?: string;
};

export type WorkerDeps = {
  file: string;
  store: ChatStore;
  turns: TurnRunner;
  settings: Settings;
  /** An @ai change's card goes to the Inbox: the worker watches the chat so it can be shown. */
  approvals: Approvals;
  audit: AuditLog;
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  ensureGraph: () => Promise<void>;
  /** The block as this model may see it. */
  read: (uuid: string, locality: Locality) => Promise<ToolOutput>;
  actions: GraphActions;
  writable: boolean;
  aiTag: string;
};
