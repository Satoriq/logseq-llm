import type { ClaudeCliOptions } from '../../providers/claude-cli-provider/types.ts';
import { MS_PER_SECOND } from '../../../../core/src/shared/units.ts';
import { homedir } from 'node:os';
import type { ContextItem } from '../../chats/chat-store/index.ts';
import type { ChatStore } from '../../chats/chat-store/index.ts';
import type { BridgeConfig, DataPaths } from '../../configuration/bridge-configuration/index.ts';
import type { Settings } from '../../configuration/bridge-settings/index.ts';
import type { McpEndpoint } from '../../mcp/mcp-endpoint/index.ts';
import { API_PRESETS, ApiProvider } from '../../providers/api-provider/index.ts';
import { selectedClaude } from '../../providers/claude-cli-provider/claude-source.ts';
import { ClaudeCliProvider } from '../../providers/claude-cli-provider/index.ts';
import { CodexCliProvider } from '../../providers/codex-cli-provider/index.ts';
import { chooseCodex, codexInstallCommands, locateCodex } from '../../providers/codex-locator/index.ts';
import type { CodexStatus } from '../../providers/codex-locator/index.ts';
import { EchoProvider } from '../../providers/echo-provider.ts';
import { OllamaProvider } from '../../providers/ollama-provider/index.ts';
import type { Provider, TurnInfo } from '../../providers/provider-types.ts';
import type { Secrets } from '../../security/keychain-secrets/index.ts';
import type { ToolRunner } from '../../tools/tool-runner/index.ts';

export type ProviderDependencies = {
  approvals: ClaudeCliOptions['approvals'];
  schedules: ClaudeCliOptions['schedules'];
  config: BridgeConfig;
  paths: DataPaths;
  settings: Settings;
  secrets: Secrets;
  store: ChatStore;
  mcp: McpEndpoint;
  runner: ToolRunner;
  bridgeUrl: () => string;
  findCodex: () => Promise<CodexStatus>;
  systemPrompt: (turn: TurnInfo) => Promise<string>;
  renderContext: (items: ContextItem[], turn: TurnInfo) => Promise<string>;
  /** A provider's session ended or was compressed, so what it was sent no longer counts as known. */
  contextLost: (chatId: string, providerId: string) => void;
};

/** Looked up each time: an extension update moves its Codex, and the panel can switch source. */
export function createCodexFinder(config: BridgeConfig, settings: Settings): () => Promise<CodexStatus> {
  return async () => {
    const locations = await locateCodex({
      home: homedir(),
      pathVariable: process.env.PATH,
      arch: process.arch,
      configuredBin: config.codexBin,
    });
    return chooseCodex(locations, await settings.codexSource(), await codexInstallCommands());
  };
}

function catalogTimeout(settings: Settings) {
  return async () => (await settings.workLimits()).catalogWaitSeconds * MS_PER_SECOND || undefined;
}

export function createApiProviders(dependencies: ProviderDependencies): ApiProvider[] {
  const { config, secrets, runner, systemPrompt, renderContext } = dependencies;
  return API_PRESETS.map(
    (preset) =>
      new ApiProvider({
        preset,
        catalogTimeout: catalogTimeout(dependencies.settings),
        secrets,
        runner,
        systemPrompt,
        renderContext,
        extraModels: config.apiModels[preset.id] ?? [],
      }),
  );
}

/** The providers that run on this Mac: the Claude and Codex CLIs, Ollama and the test echo. */
export function createLocalProviders(dependencies: ProviderDependencies): Provider[] {
  const { config, paths, settings, store, mcp, runner, systemPrompt, renderContext } = dependencies;
  const mcpClient = {
    catalogTimeout: catalogTimeout(settings),
    runDir: paths.run,
    bridgeUrl: dependencies.bridgeUrl,
    sessions: mcp.sessions,
    toolNames: mcp.toolNames.bind(mcp),
    canDelegate: async () => {
      const raw = await settings.advancedGraphTools();
      return !raw.enabled || raw.localOnly;
    },
    systemPrompt,
    renderContext,
  };
  return [
    new ClaudeCliProvider({
      ...mcpClient,
      approvals: dependencies.approvals,
      schedules: dependencies.schedules,
      bin: config.claudeBin,
      resolveBin: async () => selectedClaude(config.claudeBin, await settings.claudeSource()),
      cwd: paths.claudeCwd,
      store,
      restricted: config.claudeRestricted,
      sandbox: () => settings.sandbox(),
      contextLost: (chatId) => dependencies.contextLost(chatId, 'claude'),
      webSearch: config.webSearch,
    }),
    new CodexCliProvider({
      ...mcpClient,
      bin: async () => (await dependencies.findCodex()).path,
      cwd: paths.codexCwd,
      store,
      contextLost: (chatId) => dependencies.contextLost(chatId, 'codex'),
    }),
    new OllamaProvider({
      catalogTimeout: catalogTimeout(settings),
      url: config.ollamaUrl,
      contextTokens: config.ollamaContext,
      runner,
      systemPrompt,
      renderContext,
    }),
  ];
}

export function createEchoProvider(): Provider {
  return new EchoProvider();
}
