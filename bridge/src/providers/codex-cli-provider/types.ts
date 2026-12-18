import type { McpSessions } from '../../mcp/mcp-endpoint/index.ts';
import type { ChatStore, ContextItem } from '../../chats/chat-store/index.ts';
import type { Effort, TurnInfo, TurnMode } from '../provider-types.ts';

export type CatalogLevel = { effort?: unknown };
export type CatalogModel = {
  slug?: unknown;
  context_window?: unknown;
  display_name?: unknown;
  visibility?: unknown;
  supported_reasoning_levels?: unknown;
};

export type CodexCliOptions = {
  catalogTimeout?: () => Promise<number | undefined>;
  /**
   * The program to run: a fixed path, or a lookup asked before each use, so an extension update or
   * a new choice in the panel applies without a restart. The lookup answers null when the chosen
   * Codex isn't installed.
   */
  bin: string | (() => Promise<string | null>);
  /** Empty bridge-owned directory: no repository, project instructions or project settings. */
  cwd: string;
  /** Owner-only temporary files, deleted as soon as Codex has consumed an image. */
  runDir: string;
  bridgeUrl: () => string;
  sessions: McpSessions;
  canDelegate: () => Promise<boolean>;
  toolNames: (mode?: TurnMode, subagents?: boolean) => string[];
  store: ChatStore;
  /** Built-in prompt, user instructions and the filtered memory page. */
  systemPrompt: (turnInfo: TurnInfo) => Promise<string>;
  /** Renders the filtered page/selection attached to the last user message. */
  renderContext: (items: ContextItem[], turnInfo: TurnInfo) => Promise<string>;
  /** The chat's session may lack pages sent earlier, so send them in full next time. */
  contextLost?: (chatId: string) => void;
};

export type CodexArgsOptions = {
  bridgeUrl: string;
  allowedTools: string[];
  subagents?: boolean;
  model: string;
  effort: Effort;
  web: boolean;
  imageGeneration?: boolean;
  /** Replaces Codex's own system prompt, which is written for coding. */
  systemPromptFile: string;
  imagePaths?: readonly string[];
  /** Continue this session instead of starting one. */
  resumeSessionId?: string | undefined;
};
export type CodexItem = Record<string, unknown> & { id?: unknown; type?: unknown; text?: unknown; status?: unknown };
export type CodexEvent = Record<string, unknown> & { type?: unknown; item?: CodexItem; usage?: unknown };
