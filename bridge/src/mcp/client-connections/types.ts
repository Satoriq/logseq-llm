export const MCP_CLIENTS = ['claude-desktop', 'codex'] as const;
export type McpClientName = (typeof MCP_CLIENTS)[number];

export type ServerEntry = { command: string; args: string[]; env?: Record<string, string> };
export type ConnectClientOptions = {
  tokensFile: string;
  home: string;
  node: string;
  script: string;
  /** Written into the app's config, for a runtime that needs a variable to act as Node. */
  runtimeEnvironment?: Record<string, string>;
};
export type DisconnectClientOptions = { tokensFile: string; home: string };
