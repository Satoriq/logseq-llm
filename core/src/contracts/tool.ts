import type { ApprovalProgressPort, ApprovalRequest, ApprovalResolvedPort, ApprovalResponse } from './approval.ts';
import type { Locality } from '../policy/privacy-policy.ts';
import type { BridgeEventEmitter } from './bridge-events.ts';

/** Per-turn override for which reviewed graph changes may skip a card. */
export type ToolAutoApprove = { writes: boolean; edits: boolean; deletes: boolean };

/** A non-interactive worker turn is deliberately read-only. */
export type ToolTurnMode = 'worker';

/** Provider-neutral tool definition. */
export type ToolKind = 'read' | 'write' | 'editor';

/** A local image accompanying a read result over MCP. Data is base64 without a data URL prefix. */
export type ToolImage = { data: string; mimeType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp' };

/** A tool-specific approval request already bound to the caller's chat and turn. */
export type ToolApproveFn = (request: ApprovalRequest) => Promise<ApprovalResponse>;

export type ToolContext = {
  toolChars?: number;
  /** Who will see the result. Cloud hides #private / local-only material. */
  locality: Locality;
  signal?: AbortSignal;
  chatId?: string;
  turnId?: string;
  /** Connected app identity, if this request did not originate in a panel chat. */
  client?: string;
  /** Per-turn auto-approve choices in place of persisted runtime settings. */
  auto?: ToolAutoApprove;
  /** Shows an approval card and waits. Write tools must refuse without it. */
  approve?: ToolApproveFn;
  /** Records how an approval ended. */
  resolved?: ApprovalResolvedPort;
  /** Records reviewed batch progress. */
  progress?: ApprovalProgressPort;
  /** Requests a UI-only event. Never available to an external connected app. */
  emit?: BridgeEventEmitter;
  /** The caller accepts structured image content alongside text. */
  imageOutput?: boolean;
};

export type ToolOutput = {
  resultLimit?: number;
  /** What a model may see after the runner's review boundary. */
  text: string;
  /** UUIDs whose visible content appears in text, for a content-free audit receipt. */
  sentUuids: string[];
  /** Count of hidden items, never exposed to a model by the tool itself. */
  hiddenCount: number;
  images?: readonly ToolImage[];
};

export type ToolDef = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  kind: ToolKind;
  /** Do not offer this tool to a non-interactive worker turn. */
  chatOnly?: boolean;
  /**
   * Offer this chat-only tool to connected apps too. It reaches Logseq through the
   * Connected apps channel, which the plugin follows while Logseq runs.
   */
  apps?: boolean;
  /** Runtime feature switch. Disabled tools must not enter a model's tool list. */
  isEnabled?: (locality: Locality) => boolean | Promise<boolean>;
  /** Short content-free activity label. */
  label: (args: Record<string, unknown>) => string;
  run: (args: Record<string, unknown>, context: ToolContext) => Promise<ToolOutput>;
};
