import type { NotePassages } from '../../providers/note-passages.ts';
import type { ToolDef } from '../../tools/tool-contracts/index.ts';
import type { Locality } from '../../chats/chat-store/index.ts';
import type { AutoApprove } from '../../configuration/bridge-settings/index.ts';
import type { TurnMode } from '../../providers/provider-types.ts';
import type { ToolRunner } from '../../tools/tool-runner/index.ts';

export type McpSession = {
  passages?: NotePassages;
  token: string;
  pdfTools?: readonly ToolDef[];
  /** Immutable ceiling captured from the provider launch, including chat actions. */
  allowedTools?: readonly string[];
  chatActions?: {
    definitions: { name: string; description: string; inputSchema: unknown }[];
    planning: () => boolean;
    run: (name: string, args: Record<string, unknown>) => Promise<string>;
  };
  /** The CLI can delegate with this same token. Never expose unfiltered reads. */
  subagents?: boolean;
  chatId: string;
  turnId: string;
  locality: Locality;
  /** See modeAllows. */
  mode?: TurnMode;
  /** This turn's Auto-approve boxes, if not the ones in the settings. */
  auto?: AutoApprove;
};

/** What a session is opened for. The token is made here. */
export type McpSessionRequest = Omit<McpSession, 'token' | 'mode' | 'auto'> & {
  mode?: TurnMode | undefined;
  auto?: AutoApprove | undefined;
};

/** A connected app. Not tied to a chat or a turn. */
export type McpClient = { client: string; locality: 'cloud' };
export type McpCaller = McpSession | McpClient;
export type JsonRpcRequest = { jsonrpc: '2.0'; id?: string | number | null; method: string; params?: unknown };
export type McpReply = { status: number; body?: unknown };

export type McpEndpointOptions = {
  runner: ToolRunner;
  /** Connected apps' tokens, read on every use so that disconnect works at once. */
  clients?: () => Promise<Record<string, string>>;
  appWaitMs?: number;
  appTurnIdleMs?: number;
};

export type AppTurn = { id: string; started: number; last: number };
export type WaitingChange = { client: string; work: Promise<unknown> };
