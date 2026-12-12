import type { McpSessions } from '../../mcp/mcp-endpoint/index.ts';
import type { ContextItem } from '../../chats/chat-store/index.ts';
import type { Effort, TurnInfo, TurnMode } from '../provider-types.ts';

export type CatalogLevel = { effort?: unknown };
export type CatalogModel = { slug?: unknown; display_name?: unknown; visibility?: unknown; supported_reasoning_levels?: unknown };

export type CodexCliOptions = {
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
  toolNames: (mode?: TurnMode) => string[];
  /** Built-in prompt, user instructions and the filtered memory page. */
  systemPrompt: (turnInfo: TurnInfo) => Promise<string>;
  /** Renders the filtered page/selection attached to the last user message. */
  renderContext: (items: ContextItem[], turnInfo: TurnInfo) => Promise<string>;
};

export type CodexArgsOptions = { bridgeUrl: string; allowedTools: string[]; model: string; effort: Effort; web: boolean; imagePaths?: readonly string[] };
export type CodexItem = Record<string, unknown> & { id?: unknown; type?: unknown; text?: unknown; status?: unknown };
export type CodexEvent = Record<string, unknown> & { type?: unknown; item?: CodexItem; usage?: unknown };
