import type { ToolApprovalPort } from '../../../../core/src/tools/tool-runner.ts';
import type { ChatSchedules } from './chat-schedules.ts';
import type { ChatStore } from '../../chats/chat-store/index.ts';
import type { ContextItem } from '../../chats/chat-store/index.ts';
import type { SandboxChoice } from '../../configuration/bridge-settings/index.ts';
import type { McpSessions } from '../../mcp/mcp-endpoint/index.ts';
import type { Effort, TurnInfo, TurnMode } from '../provider-types.ts';

export type UsageWindow = { status?: unknown; utilization?: unknown; resetsAt?: unknown };
export type RetryNotice = { kind: string; message: string };

export type ClaudeCliOptions = {
  catalogTimeout?: () => Promise<number | undefined>;
  /** Your sandbox choice from the plugin settings. */
  sandbox?: () => Promise<SandboxChoice>;
  bin: string;
  resolveBin?: () => Promise<string>;
  /** Empty working directory for claude (no project CLAUDE.md, settings or files). */
  cwd: string;
  /** Where the per-turn MCP config files (mode 0600) are written. */
  runDir: string;
  /** Base URL of this bridge, known after listen(). */
  bridgeUrl: () => string;
  sessions: McpSessions;
  approvals: ToolApprovalPort;
  schedules: ChatSchedules;
  canDelegate: () => Promise<boolean>;
  toolNames: (mode?: TurnMode, subagents?: boolean) => string[];
  store: ChatStore;
  /** Built-in prompt, your instructions and the memory page, read fresh for every turn. */
  systemPrompt: (turnInfo: TurnInfo) => Promise<string>;
  /** --restricted (default true). Turn off only if your claude version rejects it. */
  restricted: boolean;
  /** Offer web search (WebSearch and WebFetch) when the user asks for it. */
  webSearch?: boolean;
  /** Renders the page/selection the user attached, filtered for this provider. */
  renderContext: (items: ContextItem[], turnInfo: TurnInfo) => Promise<string>;
  /** The chat's session was compressed: earlier pages may be gone, so send them in full next time. */
  contextLost?: (chatId: string) => void;
};

export type ClaudeArgsOptions = {
  mcpConfigPath: string;
  allowedTools: string[];
  subagents?: boolean;
  /** 0600 file with the system prompt: a file, so it doesn't show up in `ps`. */
  systemPromptFile: string;
  model: string;
  effort: Effort;
  sessionId: string;
  resume: boolean;
  restricted: boolean;
  /** Turn on claude's WebSearch tool for this turn. */
  web?: boolean;
  fallback?: string | undefined;
  compact?: string | undefined;
  fast?: boolean | undefined;
  /** Your choice in the plugin settings. */
  sandbox?: SandboxChoice | undefined;
  /** Image and PDF turns use the documented SDK user-message framing; ordinary chats stay on text input. */
  inputFormat?: 'text' | 'stream-json';
};

export type ClaudeEvent = Record<string, unknown> & { type?: string; subtype?: string };
