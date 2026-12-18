/** Allow/deny rules, e.g. "tag:private", "page:Diary", "journal:..2025-12-31". */
export type PolicyConfig = {
  deny: string[];
  allow: string[];
};

export type AutoApplyMode = 'none' | 'additions' | 'own' | 'all';
export type ReadPropertiesMode = 'names' | 'values' | 'off';

export type BridgeConfig = {
  /** Port on 127.0.0.1. The bridge never listens on any other address. */
  port: number;
  /** Exact Origin values allowed to call the bridge (the plugin's origin). */
  allowedOrigins: string[];
  /** Absolute path of the `logseq` CLI. */
  logseqBin: string;
  /** Absolute path of the `claude` CLI. */
  claudeBin: string;
  /** `codex` on PATH, or an absolute path to the Codex CLI. */
  codexBin: string;
  /** Graph the tools read. null = the CLI's current graph. */
  graph: string | null;
  /** Fallback before first startup discovers every local graph; later the settings-page list is authoritative. */
  writeGraphs: string[];
  /** Per graph: which approved-write kinds skip the card. */
  autoApply: Record<string, AutoApplyMode>;
  /** Tag put on the top block of whatever the AI writes. */
  aiTag: string;
  /** Page the AI keeps its memory on. null = no memory. */
  memoryPage: string | null;
  /** What reads show of block properties unless the model asks for them. */
  readProperties: ReadPropertiesMode;
  cliTimeoutMs: number;
  cliConcurrency: number;
  /** Pass --restricted to claude (no user/project settings, no code tools). */
  claudeRestricted: boolean;
  /** Allow Claude's web search from the panel's per-chat globe. */
  webSearch: boolean;
  /** Ollama on this Mac: http://127.0.0.1:<port> only. */
  ollamaUrl: string;
  /** Context size sent with every request to Ollama, in tokens. */
  ollamaContext: number;
  /** Extra model ids per API provider, for models newer than the built-in list. */
  apiModels: Record<string, string[]>;
  policy: PolicyConfig;
};

export type DataPaths = {
  root: string;
  config: string;
  secrets: string;
  tokens: string;
  mcpClients: string;
  chats: string;
  audit: string;
  /** Content-free per-turn timing and usage records. */
  traces: string;
  logs: string;
  run: string;
  claudeCwd: string;
  /** Empty working directory for Codex turns. It also marks which saved Codex sessions are the bridge's. */
  codexCwd: string;
  doctor: string;
  /** Your own instructions for the AI (edited in the panel). */
  instructions: string;
  /** The built-in rules, once you've edited them. */
  rules: string;
  /** The Local, Cloud and None lists from the plugin settings. */
  privacy: string;
  settings: string;
  /** @ai requests and their drafts. */
  jobs: string;
};
