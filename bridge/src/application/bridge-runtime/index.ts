import { ChatSchedules } from '../../providers/claude-cli-provider/chat-schedules.ts';
import { claudePrograms, claudeStatus } from '../../providers/claude-cli-provider/claude-source.ts';
import { codexLogin } from '../../providers/codex-cli-provider/codex-process.ts';
import { randomUUID } from 'node:crypto';
import { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import { MS_PER_MINUTE } from '../../../../core/src/shared/units.ts';
import { INBOX_CHAT_ID, Worker } from '../../automation/graph-request-worker/index.ts';
import type { ChatMeta } from '../../chats/chat-store/index.ts';
import { saveChat } from '../../chats/save-chat.ts';
import { TurnRunner } from '../../chats/turn-runner/index.ts';
import { createBridgeServer, listen } from '../../http/bridge-http-server/index.ts';
import { APPS_CHAT_ID } from '../../mcp/client-connections/index.ts';
import { log } from '../../observability/bridge-logger/index.ts';
import type { ApiProvider } from '../../providers/api-provider/index.ts';
import type { CodexStatus } from '../../providers/codex-locator/index.ts';
import { removeStaleRunArtifacts } from '../../runtime/turn-artifacts.ts';
import { keychain } from '../../security/keychain-secrets/index.ts';
import type { ToolContext } from '../../tools/tool-contracts/index.ts';
import { createApiKeys } from './api-key-store.ts';
import { AttachedContext } from './attached-context.ts';
import {
  createApiProviders,
  createCodexFinder,
  createEchoProvider,
  createLocalProviders,
} from './runtime-providers.ts';
import type { ProviderDependencies } from './runtime-providers.ts';
import { connectGraph, createToolServices, openStorage, RuntimeLinks } from './runtime-services.ts';
import type { RuntimeGraph, RuntimeStorage, RuntimeTools } from './runtime-services.ts';
import { createSystemPrompt } from './turn-prompts.ts';
import type { Runtime, RuntimeOptions } from './types.ts';

export type { Graph, Runtime, RuntimeOptions } from './types.ts';
export { graphNamesFromList } from '../../graph/graph-list-utils.ts';
export { buildGraph, enableKnownGraphsByDefault } from './graph-factory.ts';

type RuntimeServices = RuntimeStorage & RuntimeGraph & RuntimeTools;
type ModelProviders = {
  turnRunner: TurnRunner;
  apiProviders: ApiProvider[];
  schedules: ChatSchedules;
  findCodex: () => Promise<CodexStatus>;
};

/** The composition root: storage, then the graph, then the tools over it, then models, then HTTP. */
export async function createRuntime(options: RuntimeOptions): Promise<Runtime> {
  // A crash bypasses provider cleanup. This directory is bridge-owned and contains only
  // deliberately named short-lived artifacts, so clear them before any new turn starts.
  await removeStaleRunArtifacts(options.paths.run);
  const links = new RuntimeLinks(options.config.port);
  const storage = await openStorage(options);
  const graphServices = await connectGraph(options, storage, links);
  const tools = createToolServices(options, { ...storage, ...graphServices }, links);
  const services: RuntimeServices = { ...storage, ...graphServices, ...tools };
  await services.store.ensure(APPS_CHAT_ID, 'Connected apps');
  await services.store.ensure(INBOX_CHAT_ID, 'Inbox');

  const models = createModels(options, services, links);
  const { turnRunner } = models;
  links.turnRunner = turnRunner;
  endTurnsWhenGraphMoves(services, turnRunner);
  const server = createServer(options, services, models);
  server.once('close', () => models.schedules.clear());
  return {
    server,
    turns: turnRunner,
    store: services.store,
    mcp: services.mcp,
    approvals: services.approvals,
    listen: async (requestedPort: number) => {
      links.port = await listen(server, requestedPort);
      // Queued requests are durable. Only resume them once the bridge can receive tool calls.
      void turnRunner.resumeQueues().catch(() => log.error('could not resume queued turns'));
      return links.port;
    },
  };
}

function createModels(options: RuntimeOptions, services: RuntimeServices, links: RuntimeLinks): ModelProviders {
  const { config, paths } = options;
  const { store, settings, audit, review, graph, mcp, runner, instructions } = services;
  const attachedContext = new AttachedContext({
    graph: {
      reader: graph.reader,
      policy: graph.policy,
      ensureGraph: () => graph.guard.ensureGraphOpen(),
      propertyMode: config.readProperties,
    },
    review,
    audit,
  });
  const findCodex = createCodexFinder(config, settings);
  const schedules = new ChatSchedules(async (chatId, sessionId, text, model, effort) => {
    if (links.turnRunner.running().includes(chatId)) return 'busy';

    const chat = await store.get(chatId);
    if (chat?.claudeSessionId !== sessionId) return false;

    await links.turnRunner.start(chatId, {
      text,
      model,
      effort,
      providerId: 'claude',
      web: false,
      contextUuids: [],
      options: chat.options?.instructions ? { instructions: chat.options.instructions } : {},
    });
    return true;
  });
  graph.guard.onMove(() => schedules.clear());
  const dependencies: ProviderDependencies = {
    approvals: services.approvals,
    schedules,
    config,
    paths,
    settings,
    secrets: options.secrets ?? keychain,
    store,
    mcp,
    runner,
    bridgeUrl: () => `http://127.0.0.1:${links.port}`,
    findCodex,
    systemPrompt: createSystemPrompt({ instructions, settings, audit, review, memory: graph.memory }),
    renderContext: (items, turn) => attachedContext.render(items, turn),
    contextLost: (chatId, providerId) => attachedContext.forget(chatId, providerId),
  };
  const apiProviders = createApiProviders(dependencies);
  const providers = [...createLocalProviders(dependencies), ...apiProviders, createEchoProvider()];
  return { schedules, turnRunner: createTurnRunner(options, services, providers), apiProviders, findCodex };
}

function createTurnRunner(
  options: RuntimeOptions,
  services: RuntimeServices,
  providers: ConstructorParameters<typeof TurnRunner>[0]['providers'],
): TurnRunner {
  const { store, settings, audit, traces, notes, review, approvals } = services;
  return new TurnRunner({
    approvals,
    store,
    providers,
    audit,
    traces,
    epoch: randomUUID(),
    runDir: options.paths.run,
    limits: () => settings.workLimits(),
    apiTimeoutMs: async () => (await settings.apiTimeoutMinutes()) * MS_PER_MINUTE,
    notes,
    review,
    // A cancelled or finished turn can't apply anything any more.
    onSettled: (chatId) => approvals.rejectAll(chatId, 'cancelled'),
  });
}

/** One graph at a time: what was running belongs to the graph you left, so it ends here. */
function endTurnsWhenGraphMoves(services: RuntimeServices, turnRunner: TurnRunner): void {
  const { graph, settings, approvals } = services;
  graph.guard.onMove((graphName) => {
    settings.graph = graphName;

    for (const chatId of turnRunner.running()) {
      turnRunner.eventLog(chatId).append(BRIDGE_EVENT.notice, {
        message: `Logseq moved to "${graphName}", so this reply was stopped.`,
      });
    }

    turnRunner.prompts.clear();
    turnRunner.cancelAll();
    approvals.rejectAll(APPS_CHAT_ID, 'cancelled');
  });
}

function isGraphWritable({ config }: RuntimeOptions, { graph }: RuntimeServices): boolean {
  return graph.guard.graph !== null && config.writeGraphs.includes(graph.guard.graph);
}

function createWorker(options: RuntimeOptions, services: RuntimeServices, turnRunner: TurnRunner): Worker | undefined {
  const { store, settings, approvals, audit, graph } = services;
  const { actions } = graph;
  const getBlockTool = graph.tools.find((tool) => tool.name === 'get_block');
  if (!actions || !getBlockTool) return undefined;

  return new Worker({
    file: options.paths.jobs,
    store,
    turns: turnRunner,
    settings,
    approvals,
    audit,
    reader: graph.reader,
    policy: graph.policy,
    ensureGraph: () => graph.guard.ensureGraphOpen(),
    read: (uuid, locality) => getBlockTool.run({ uuid, depth: 2 }, { locality }),
    actions,
    get writable() {
      return isGraphWritable(options, services);
    },
    aiTag: options.config.aiTag,
  });
}

/** Saving a chat is the user's own action, so its card belongs to the chat rather than to a model turn. */
function createSaveChat(
  { store, approvals, graph }: RuntimeServices,
  turnRunner: TurnRunner,
): ((chat: ChatMeta) => Promise<number>) | undefined {
  const { actions } = graph;
  if (!actions) return undefined;

  return (chat) => {
    const turnId = randomUUID();
    const toolContext: ToolContext = {
      locality: 'local',
      chatId: chat.id,
      turnId,
      approve: (request) => approvals.request(chat.id, turnId, request),
      resolved: (view, outcome, detail) => approvals.resolved(view, outcome, detail),
      progress: (view, completed, total) => approvals.progress(view, completed, total),
    };

    const onDone = (error?: unknown): void => {
      if (!error) return;

      const message = `This chat wasn't saved: ${(error as Error).message}`;
      turnRunner.eventLog(chat.id).append(BRIDGE_EVENT.notice, { message });
    };

    return saveChat(chat, { store, actions, toolContext, onDone });
  };
}

/** What only the normal Bridge CLI passes in; without them their routes answer "not found" or refuse. */
function systemControls({
  agentControl,
  microphoneLauncher,
  pairing,
}: RuntimeOptions): Pick<RuntimeOptions, 'agentControl' | 'microphoneLauncher' | 'pairing'> {
  return {
    ...(agentControl ? { agentControl } : {}),
    ...(microphoneLauncher ? { microphoneLauncher } : {}),
    ...(pairing ? { pairing } : {}),
  };
}

function createServer(
  options: RuntimeOptions,
  services: RuntimeServices,
  { turnRunner, apiProviders, findCodex }: ModelProviders,
): ReturnType<typeof createBridgeServer> {
  const { config, paths, tokens } = options;
  const { store, mcp, approvals, instructions, settings, consult, noteSearch, privacy, graph, audit } = services;
  const worker = createWorker(options, services, turnRunner);
  const saveChatAction = createSaveChat(services, turnRunner);
  const forgetCachedKey = (providerId: string): void =>
    apiProviders.find((provider) => provider.id === providerId)?.forgetKeyCache();

  return createBridgeServer({
    port: config.port,
    allowedOrigins: config.allowedOrigins,
    tokens,
    store,
    turns: turnRunner,
    mcp,
    approvals,
    instructions,
    settings,
    consult,
    claudeStatus: async () =>
      claudeStatus(await claudePrograms(config.claudeBin), await settings.claudeSource(), paths.claudeCwd),
    codex: { status: findCodex, login: (path) => codexLogin(path, paths.codexCwd) },
    apiKeys: createApiKeys(options.secrets ?? keychain, forgetCachedKey),
    ...(worker ? { worker } : {}),
    noteSearch,
    ...(saveChatAction ? { saveChat: saveChatAction } : {}),
    ...(graph.actions ? { undoChange: graph.actions.undoChange } : {}),
    privacy,
    followGraph: (expectedGraph) =>
      expectedGraph === undefined ? graph.guard.refresh() : graph.guard.selectOpenGraph(expectedGraph),
    graphName: () => graph.guard.graph,
    ...(graph.assets ? { graphAssets: graph.assets } : {}),
    get writable() {
      return isGraphWritable(options, services);
    },
    audit,
    editorActions: services.editorActions,
    logsDir: paths.logs,
    memoryPage: graph.memory?.title ?? null,
    ...systemControls(options),
  });
}
