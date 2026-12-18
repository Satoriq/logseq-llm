import type { ApiKeyStatus } from '../../../../core/src/contracts/bridge-api.ts';
import type { Approvals } from '../../approvals/approval-queue/index.ts';
import type { Worker } from '../../automation/graph-request-worker/index.ts';
import type { ChatMeta, ChatStore } from '../../chats/chat-store/index.ts';
import type { TurnRunner } from '../../chats/turn-runner/index.ts';
import type { Settings } from '../../configuration/bridge-settings/index.ts';
import type { McpEndpoint } from '../../mcp/mcp-endpoint/index.ts';
import type { AuditLog } from '../../observability/audit-log/index.ts';
import type { PrivacyRules } from '../../policy/privacy-levels/index.ts';
import type { Instructions } from '../../prompts/custom-instructions.ts';
import type { PanelPairing } from '../../security/panel-pairing/index.ts';
import type { Tokens } from '../../security/token-authentication/index.ts';
import type { Consult } from '../../tools/cloud-consultation/index.ts';
import type { EditorActions } from '../../tools/editor-actions.ts';
import type { PanelNoteSearch } from '../../rag/panel-note-search.ts';
import type { AgentController } from '../../automation/login-agent/index.ts';
import type { MicrophoneLauncherControl } from '../../automation/microphone-launcher/index.ts';
import type { GraphAssets } from '../../graph/graph-assets/index.ts';
import type { CodexStatus } from '../../providers/codex-locator/index.ts';

export type { ApiKeyStatus } from '../../../../core/src/contracts/bridge-api.ts';
export type ApiKeys = {
  list: () => Promise<ApiKeyStatus[]>;
  save: (providerId: string, key: string) => Promise<'saved' | 'unknown' | 'invalid' | 'failed'>;
  remove: (providerId: string) => Promise<'removed' | 'unknown' | 'failed'>;
};

export type ServerDeps = {
  port: number;
  allowedOrigins: readonly string[];
  tokens: Tokens;
  store: ChatStore;
  turns: TurnRunner;
  /** MCP endpoint for `claude -p` (per-process tokens). Optional so tests can omit it. */
  mcp?: McpEndpoint;
  approvals?: Approvals;
  /** Your own instructions for the AI. Optional so tests can omit it. */
  instructions?: Instructions;
  /** Settings from the panel. Optional so tests can omit it. */
  settings?: Settings;
  /** Which cloud model a local model may ask. Optional so tests can omit it. */
  consult?: Consult;
  /** @ai requests in your notes. Optional so tests can omit it. */
  worker?: Worker;
  /** API keys for the API providers, kept in the macOS Keychain. Never returned, only whether set. */
  apiKeys?: ApiKeys;
  /** Which Codex the bridge runs (the ChatGPT extension's or the standalone CLI) and what's installed. */
  claudeStatus?: () => Promise<import('../../../../core/src/contracts/bridge-api.ts').ClaudeStatus>;
  codex?: {
    status: () => Promise<CodexStatus>;
    login?: (path: string) => Promise<import('../../../../core/src/contracts/bridge-api.ts').CodexLogin>;
  };
  /** Local semantic index and setup controls. */
  /** search_knowledge requests waiting for the panel's answer. */
  noteSearch?: PanelNoteSearch;
  /** Fixed, plugin-only controls for the bridge's macOS login agent. */
  agentControl?: AgentController;
  /** Gives the panel its token for a one-time secret. Absent in tests and one-off bridges. */
  pairing?: PanelPairing;
  /** Plugin-only: builds the macOS Logseq + Mic launcher and puts it in the Dock in Logseq's place. */
  microphoneLauncher?: MicrophoneLauncherControl;
  /** Starts saving a chat to a page and returns how many messages are new. Optional so tests can omit it. */
  saveChat?: (chat: ChatMeta) => Promise<number>;
  /** Takes back a change that offered Undo; false when it isn't known any more. Optional so tests can omit it. */
  undoChange?: (approvalId: string) => Promise<boolean>;
  /** Looks for the graph Logseq has open now, or verifies a plugin-reported active graph. */
  followGraph?: (expectedGraph?: string) => Promise<void>;
  /** The graph name confirmed by GraphGuard after following the app. */
  graphName?: () => string | null;
  /** In-memory reader for standard local assets belonging to the active graph. */
  graphAssets?: GraphAssets;
  /** The lists in the plugin settings. Optional so tests can omit it. */
  privacy?: PrivacyRules;
  /** The AI can write to the configured graph at all. */
  writable?: boolean;
  /** Title of the AI's memory page, for the panel's link (null = memory off). */
  memoryPage?: string | null;
  audit?: AuditLog;
  /** Completion channel for approved plugin-only editor actions. */
  editorActions?: EditorActions;
  /** LaunchAgent diagnostics live here. Old lines mentioning a deleted chat are scrubbed too. */
  logsDir?: string;
};
