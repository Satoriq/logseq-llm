import type { Server } from 'node:http';
import type { Approvals } from '../../approvals/approval-queue/index.ts';
import type { ChatStore } from '../../chats/chat-store/index.ts';
import type { TurnRunner } from '../../chats/turn-runner/index.ts';
import type { BridgeConfig, DataPaths } from '../../configuration/bridge-configuration/index.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { McpEndpoint } from '../../mcp/mcp-endpoint/index.ts';
import type { PrivacyRules } from '../../policy/privacy-levels/index.ts';
import type { Policy } from '../../policy/privacy-policy/index.ts';
import type { Secrets } from '../../security/keychain-secrets/index.ts';
import type { PanelPairing } from '../../security/panel-pairing/index.ts';
import type { Tokens } from '../../security/token-authentication/index.ts';
import type { GraphGuardPort } from '../../tools/graph-read-tools.ts';
import type { GraphActions } from '../../tools/graph-write-tools/index.ts';
import type { LocalTool } from '../../tools/tool-runner/index.ts';
import type { ToolDef } from '../../tools/tool-contracts/index.ts';
import type { MemoryPage } from '../../memory/memory-page/index.ts';
import type { LogseqCli } from '../../tools/logseq-cli/index.ts';
import type { AgentController } from '../../automation/login-agent/index.ts';
import type { MicrophoneLauncherControl } from '../../automation/microphone-launcher/index.ts';
import type { GraphAssets } from '../../graph/graph-assets/index.ts';

/** The graph-facing services shared by the bridge's command and HTTP entry points. */
export type Graph = {
  /** The local CLI adapter used for graph operations. */
  cli: LogseqCli;
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  guard: GraphGuardPort;
  tools: ToolDef[];
  /** The AI's memory page (config "memoryPage"); absent = no memory. */
  memory?: MemoryPage;
  /** Saving a chat and posting a reply. Absent when writes aren't wired. */
  actions?: GraphActions;
  /** Write tools only local models get. */
  localTools?: LocalTool[];
  /** The lists in the plugin settings. Absent without a data folder. */
  privacy?: PrivacyRules;
  /** Bounded local assets from the graph the Logseq plugin has reported. */
  assets?: GraphAssets;
};

export type Runtime = {
  server: Server;
  turns: TurnRunner;
  store: ChatStore;
  mcp: McpEndpoint;
  approvals: Approvals;
  /** Listens on 127.0.0.1:<port> (0 = any free port) and returns the port. */
  listen: (port: number) => Promise<number>;
};

export type RuntimeOptions = {
  config: BridgeConfig;
  paths: DataPaths;
  tokens: Tokens;
  graph?: Graph;
  secrets?: Secrets;
  /** Present only for the normal bridge CLI: tests and embedded runtimes expose no OS controls. */
  agentControl?: AgentController;
  microphoneLauncher?: MicrophoneLauncherControl;
  pairing?: PanelPairing;
};
