export const MCP_CLIENTS = ['claude-desktop', 'codex'] as const;
export type McpClientName = (typeof MCP_CLIENTS)[number];

export type ServerEntry = { command: string; args: string[] };
export type ConnectClientOptions = { tokensFile: string; home: string; node: string; script: string };
export type DisconnectClientOptions = { tokensFile: string; home: string };
