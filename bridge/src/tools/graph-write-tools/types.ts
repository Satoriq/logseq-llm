import type { ApprovalRequest } from '../../approvals/approval-queue/index.ts';
import type { AutoApplyMode } from '../../configuration/bridge-configuration/index.ts';
import type { AutoApprove } from '../../configuration/bridge-settings/index.ts';
import type { AuditLog } from '../../observability/audit-log/index.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { Policy } from '../../policy/privacy-policy/index.ts';
import type { CliRequest, CliResult } from '../logseq-cli/index.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../tool-contracts/index.ts';
import type { LocalTool } from '../tool-runner/index.ts';
import type { EditorActions } from '../editor-actions.ts';

export type WriteToolDeps = {
  run: (request: CliRequest) => Promise<CliResult>;
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  ensureGraph: () => Promise<void>;
  graph: string | null;
  writeGraphs: readonly string[];
  /** For the temporary blocks file (mode 0600), deleted when the approval is settled. */
  runDir: string;
  audit?: AuditLog;
  /** This graph's autoApply setting (default none). */
  autoApply?: AutoApplyMode;
  /** The panel's Auto-approve boxes for this graph. When saved, they replace autoApply. */
  autoApprove?: () => Promise<AutoApprove | null>;
  /** What the AI created in each chat (for autoApply "own"). */
  own?: OwnBlocks;
  /** Tag for AI-written blocks (default "ai"). */
  aiTag?: string;
  aiTagEnabled?: () => Promise<boolean>;
  /** The AI's memory page: enables remember / forget. */
  memory?: {
    title: string;
    invalidate: () => void;
    /** Whether a memory from this reply may skip its card. Absent = always ask. */
    savesSilently?: (reply: Pick<ToolContext, 'chatId' | 'turnId'>) => Promise<boolean>;
  };
  /** Approved page rename requests are executed by the Logseq plugin, not by a guessed CLI flag. */
  editorActions?: EditorActions;
};

export type OwnBlocks = {
  list: (chatId: string) => Promise<Set<string>>;
  add: (chatId: string, uuids: string[]) => Promise<void>;
};

export type SaveChatInput = {
  /** A title for a new page. */
  title: string;
  /** The page an earlier save used, if it's still there. */
  existing: string | null;
  /** One block each. */
  messages: string[];
  /** Part of it was with a local model, so the page is kept from cloud models. */
  keepLocal: boolean;
  /** How far it got, also after an Abort or a failure. */
  saved: (page: string, count: number) => Promise<void>;
};

/** What only the bridge can start, never a model. */
export type GraphActions = {
  recentlyWritten?: (id: number) => boolean;
  saveChat: (input: SaveChatInput, toolContext: ToolContext) => Promise<ToolOutput>;
  /** Warnings to show next to a draft reply. */
  replyWarnings: (text: string, toolContext: ToolContext) => Promise<string[]>;
  /** Adds a reply as one block, word for word. A comment gets a comment after it, a block a child. */
  postReply: (uuid: string, text: string, comment: boolean) => Promise<string[]>;
  /** Takes back a change that offered Undo. False when this Bridge process no longer knows it. */
  undoChange: (approvalId: string) => Promise<boolean>;
};

export type Applied = {
  /** For the model (may list block ids). */
  summary: string;
  /** For the card (short, no ids). */
  short: string;
  targetUuids: string[];
  /** New blocks/pages, remembered as the AI's own in this chat. */
  created?: string[];
  /** Takes the change back, or throws why it can't. */
  undo?: () => Promise<void>;
};

export type ApplyOpts = { signal?: AbortSignal; progress?: (done: number, total: number) => void };
export type Prepared = {
  approval: ApprovalRequest;
  /** Runs the change exactly as previewed. */
  apply: (applyOptions: ApplyOpts) => Promise<Applied>;
  cleanup?: () => Promise<void>;
  targetUuids: string[];
  /** For edits/deletes: the blocks that must all be the AI's own (this chat) for autoApply "own". */
  ownTargets?: string[];
  /** A memory that is saved without a card, with Undo on its line. */
  isSilent?: boolean;
};

export type GraphWrites = { tools: ToolDef[]; localTools: LocalTool[]; actions: GraphActions };
