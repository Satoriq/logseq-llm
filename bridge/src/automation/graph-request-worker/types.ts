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

export type { Job, JobState } from '../../../../core/src/contracts/inbox-jobs.ts';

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
