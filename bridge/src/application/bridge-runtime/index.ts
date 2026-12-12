import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { Approvals } from '../../approvals/approval-queue/index.ts';
import { ContentReview, ReviewAbortedError } from '../../approvals/content-review/index.ts';
import type { ApprovalRequest, ApprovalView, Outcome } from '../../approvals/approval-queue/index.ts';
import { AuditLog } from '../../observability/audit-log/index.ts';
import { log } from '../../observability/bridge-logger/index.ts';
import { TraceLog } from '../../observability/turn-traces/index.ts';
import { ChatStore } from '../../chats/chat-store/index.ts';
import { TurnRunner } from '../../chats/turn-runner/index.ts';
import { removeStaleRunArtifacts } from '../../runtime/turn-artifacts.ts';
import { saveChat } from '../../chats/save-chat.ts';
import type { ChatMeta } from '../../chats/chat-store/index.ts';
import type { AutoApplyMode, BridgeConfig, DataPaths } from '../../configuration/bridge-configuration/index.ts';
import { GraphReader } from '../../graph/graph-reader/index.ts';
import { GraphAssets } from '../../graph/graph-assets/index.ts';
import { graphNamesFromList } from '../../graph/graph-list-utils.ts';
import { createBridgeServer, listen } from '../../http/bridge-http-server/index.ts';
import { APPS_CHAT_ID, readClientTokens } from '../../mcp/client-connections/index.ts';
import { McpEndpoint } from '../../mcp/mcp-endpoint/index.ts';
import { Consult, consultTool } from '../../tools/cloud-consultation/index.ts';
import { ToolRunner } from '../../tools/tool-runner/index.ts';
import type { TurnInfo } from '../../providers/provider-types.ts';
import { Policy } from '../../policy/privacy-policy/index.ts';
import { PrivacyRules } from '../../policy/privacy-levels/index.ts';
import { parseRules } from '../../policy/privacy-rules/index.ts';
import { ClaudeCliProvider } from '../../providers/claude-cli-provider/index.ts';
import { CodexCliProvider } from '../../providers/codex-cli-provider/index.ts';
import { chooseCodex, codexInstallCommands, locateCodex } from '../../providers/codex-locator/index.ts';
import type { CodexStatus } from '../../providers/codex-locator/index.ts';
import { isPlausibleApiKey, keychain } from '../../security/keychain-secrets/index.ts';
import type { ApiKeys } from '../../http/bridge-http-server/types.ts';
import { API_PRESETS, ApiProvider } from '../../providers/api-provider/index.ts';
import { OllamaProvider } from '../../providers/ollama-provider/index.ts';
import { autoApproveFrom, Settings } from '../../configuration/bridge-settings/index.ts';
import type { AdvancedGraphTools } from '../../configuration/bridge-settings/index.ts';
import { INBOX_CHAT_ID, Worker, workerPrompt } from '../../automation/graph-request-worker/index.ts';
import type { AutoApprove } from '../../configuration/bridge-settings/index.ts';
import { EchoProvider } from '../../providers/echo-provider.ts';
import { LogseqCli } from '../../tools/logseq-cli/index.ts';
import { GraphGuard, readTools } from '../../tools/graph-read-tools.ts';
import type { GraphGuardPort } from '../../tools/graph-read-tools.ts';
import { Instructions } from '../../prompts/custom-instructions.ts';
import { MemoryPage, memoryForPrompt, memoryOffSection, memorySection } from '../../memory/memory-page/index.ts';
import type { ToolDef } from '../../tools/tool-contracts/index.ts';
import { graphWrites } from '../../tools/graph-write-tools/index.ts';
import type { OwnBlocks } from '../../tools/graph-write-tools/index.ts';
import { editorTools } from '../../tools/editor-tools/index.ts';
import { EditorActions } from '../../tools/editor-actions.ts';
import { advancedGraphTools } from '../../tools/advanced-graph-tools/index.ts';
import { NoteSources } from '../../rag/note-sources.ts';
import { PanelNoteSearch, searchKnowledgeTool } from '../../rag/panel-note-search.ts';
import { renderAttachedContextUpdates } from '../../chats/context-renderer.ts';
import type { AttachedContextVersion } from '../../chats/context-renderer.ts';
import type { ContextItem } from '../../chats/chat-store/index.ts';
import type { Graph, Runtime, RuntimeOptions } from './types.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';

export type { Graph, Runtime, RuntimeOptions } from './types.ts';

/** Wires config → graph backend → reader → policy → tools. Shared by `start`, `tool` and `check-claude`. */
function privacyRules(config: BridgeConfig, paths: DataPaths, policy: Policy, memory: MemoryPage | undefined): PrivacyRules {
  return new PrivacyRules({ file: paths.privacy, policy, fixed: config.policy.deny.length + config.policy.allow.length, changed: () => memory?.invalidate(), writeGraphs: config.writeGraphs });
}

/** The panel's lists are per graph: whichever graph the CLI reads, its lists are in force. */
function followPrivacy(guard: GraphGuardPort, privacy: PrivacyRules): PrivacyRules {
  privacy.use(guard.graph);
  guard.onMove((graphName) => privacy.use(graphName));
  return privacy;
}

export { graphNamesFromList } from '../../graph/graph-list-utils.ts';

/** New installations begin with every known graph enabled; a setting-page removal becomes durable. */
export async function enableKnownGraphsByDefault(graph: Graph, privacy: PrivacyRules): Promise<void> {
  if (privacy.hasWriteGraphChoice) return;
  const listed = await graph.cli.runDiagnostic(['graph', 'list']);
  if (!listed.ok) return;
  const names = graphNamesFromList(listed.stdout);
  if (names.length > 0) await privacy.setWriteGraphs(names);
}

function autoApplyMode(config: BridgeConfig, graph: string | null): AutoApplyMode {
  return graph !== null ? (config.autoApply[graph] ?? 'none') : 'none';
}

/** With `paths`, the write tools are included too (they need the run dir and the audit log). */
export function buildGraph(
  config: BridgeConfig,
  paths?: DataPaths,
  ownBlocks?: OwnBlocks,
  autoApprove?: () => Promise<AutoApprove | null>,
  advancedSettings?: () => Promise<AdvancedGraphTools>,
  editorActions?: EditorActions,
): Graph {
  const cli = new LogseqCli({ bin: config.logseqBin, writeGraphs: config.writeGraphs, timeoutMs: config.cliTimeoutMs, concurrency: config.cliConcurrency });
  const reader: GraphPort<GNode, PropertyInfo> = new GraphReader({ run: (request) => cli.run(request), graph: config.graph });
  const guard: GraphGuardPort = new GraphGuard({ graph: config.graph, serverList: () => cli.serverList(), stopWorker: (graphName) => cli.stopWorker(graphName) });
  const policy = new Policy({ deny: parseRules(config.policy.deny), allow: parseRules(config.policy.allow) });
  const assets = new GraphAssets();
  const ensureGraph = (): Promise<void> => guard.ensure();
  const tools = readTools({ reader, policy, ensureGraph, propertyMode: config.readProperties, assetImages: (nodes) => assets.imagesFor(guard.graph, nodes) });
  tools.push(...editorTools({ reader, policy, ensureGraph }));
  tools.push(
    ...advancedGraphTools({
      run: (request) => cli.run(request),
      graph: () => guard.graph,
      ensureGraph,
      settings: advancedSettings ?? (async () => ({ enabled: false, localOnly: false })),
    }),
  );
  const getPageTool = tools.find((tool) => tool.name === 'get_page') as ToolDef;
  const memory = config.memoryPage
    ? new MemoryPage({ title: config.memoryPage, read: (locality) => getPageTool.run({ title: config.memoryPage as string, depth: 2, include_ids: true }, { locality }) })
    : undefined;
  guard.onMove((graphName) => {
    reader.use(graphName);
    assets.clear();
    memory?.invalidate();
  });
  const privacy = paths ? privacyRules(config, paths, policy, memory) : undefined;
  if (privacy) followPrivacy(guard, privacy);
  const writes = paths
    ? graphWrites({
        run: (request) => cli.run(request),
        reader,
        policy,
        ensureGraph,
        get graph() {
          return guard.graph;
        },
        writeGraphs: config.writeGraphs,
        runDir: paths.run,
        audit: new AuditLog(paths.audit),
        get autoApply() {
          return autoApplyMode(config, guard.graph);
        },
        ...(autoApprove ? { autoApprove } : {}),
        aiTag: config.aiTag,
        ...(ownBlocks ? { own: ownBlocks } : {}),
        ...(memory ? { memory } : {}),
        ...(editorActions ? { editorActions } : {}),
      })
    : null;
  if (writes) tools.push(...writes.tools);
  return { cli, reader, policy, guard, tools, assets, ...(memory ? { memory } : {}), ...(writes ? { actions: writes.actions, localTools: writes.localTools } : {}), ...(privacy ? { privacy } : {}) };
}

export async function createRuntime(options: RuntimeOptions): Promise<Runtime> {
  const { config, paths, tokens } = options;
  // A crash bypasses provider cleanup. This directory is bridge-owned and contains only
  // deliberately named short-lived artifacts, so clear them before any new turn starts.
  await removeStaleRunArtifacts(paths.run);
  const store = new ChatStore(paths.chats);
  // Blocks the AI created per chat, kept in the chat's metadata (UUIDs only).
  const ownBlocks: OwnBlocks = {
    list: async (chatId) => new Set((await store.get(chatId))?.aiCreated ?? []),
    add: async (chatId, uuids) => {
      const meta = await store.get(chatId);
      if (!meta) return;
      const createdBlockUuids = new Set(meta.aiCreated ?? []);
      for (const uuid of uuids) createdBlockUuids.add(uuid.toLowerCase());
      await store.update(chatId, { aiCreated: [...createdBlockUuids].slice(-5000) });
    },
  };
  const settings = new Settings({ file: paths.settings, graph: config.graph, fallback: (graphName) => autoApproveFrom(autoApplyMode(config, graphName)) });
  // A connected app's request reaches the plugin on the Connected apps channel (the
  // closures run later, once the event log and graph exist).
  const appEvents = (type: string, data: Record<string, unknown>): void => {
    eventLogFor(APPS_CHAT_ID).append(type, data);
  };
  const editorActions = new EditorActions({ appEvents, graph: (): string | null => graph.guard.graph });
  const graph = options.graph ?? buildGraph(config, paths, ownBlocks, () => settings.saved(), () => settings.advancedGraphTools(), editorActions);
  const privacy = graph.privacy ?? followPrivacy(graph.guard, privacyRules(config, paths, graph.policy, graph.memory));
  await enableKnownGraphsByDefault(graph, privacy);
  // No note index here: the panel's browser index finds notes, this re-reads them.
  const notes = new NoteSources({ reader: graph.reader, policy: graph.policy, ensureGraph: () => graph.guard.ensure() });
  const audit = new AuditLog(paths.audit);
  const traces = new TraceLog(paths.traces);
  // The cache holds UUIDs, requested view flags and SHA-256 fingerprints only. It makes repeated
  // page context incremental without keeping another copy of the user's graph text in memory.
  const attachedContextByRecipient = new Map<string, Map<string, AttachedContextVersion>>();
  const contextVersionKey = (entry: AttachedContextVersion): string => `${entry.uuid}:${entry.metadata ? 'm' : ''}${entry.text ? 't' : ''}`;
  const versionsFor = ({ chatId, providerId, locality }: TurnInfo): Map<string, AttachedContextVersion> => {
    const recipientKey = `${chatId}:${providerId ?? locality}`;
    let versions = attachedContextByRecipient.get(recipientKey);
    if (versions) return versions;
    if (attachedContextByRecipient.size >= 160) attachedContextByRecipient.delete(attachedContextByRecipient.keys().next().value as string);
    versions = new Map();
    attachedContextByRecipient.set(recipientKey, versions);
    return versions;
  };
  let listeningPort = config.port;
  let turnRunner: TurnRunner | undefined;
  const eventLogFor = (chatId: string) => (turnRunner as TurnRunner).eventLog(chatId);
  const approvals = new Approvals({ events: eventLogFor });
  // search_knowledge asks the panel showing the chat (or, for a connected app, the plugin on
  // the Connected apps channel) to search its index.
  const noteSearch = new PanelNoteSearch({ panelWatching: (chatId) => approvals.hasUi(chatId), graph: () => graph.guard.graph });
  graph.tools.push(searchKnowledgeTool(noteSearch, notes, { chatId: APPS_CHAT_ID, emit: appEvents, app: true }));
  await store.ensure(APPS_CHAT_ID, 'Connected apps');
  await store.ensure(INBOX_CHAT_ID, 'Inbox');
  const consult = new Consult({ settings, providers: () => turnRunner?.providers() ?? [] });
  // Global banned words: every note-bearing text a model gets passes this first (see content-review).
  const review = new ContentReview({
    words: () => settings.bannedWords(),
    request: (chatId, turnId, request) => approvals.request(chatId, turnId, request),
    resolved: (view, outcome, detail) => approvals.resolved(view, outcome, detail),
    cancel: (chatId) => void turnRunner?.cancel(chatId),
    notice: (chatId, turnId, message) => eventLogFor(chatId).append('notice', { message }, turnId),
    audit: (entry) => audit.record(entry),
  });
  const runner = new ToolRunner({ tools: graph.tools, localOnly: [consultTool(consult, audit), ...(graph.localTools ?? [])], audit, events: eventLogFor, approvals, review });
  const mcp = new McpEndpoint({ runner, clients: () => readClientTokens(paths.mcpClients) });
  const getBlockTool = graph.tools.find((tool) => tool.name === 'get_block');

  const renderContext = async (items: ContextItem[], turn: TurnInfo): Promise<string> => {
    const { chatId, turnId, locality } = turn;
    try {
      const versions = versionsFor(turn);
      // Only a recipient that still holds earlier prompts may skip an unchanged page. The others
      // replay typed messages only, so they get every attached page in full each time.
      const rendered = await renderAttachedContextUpdates(
        { reader: graph.reader, policy: graph.policy, ensureGraph: () => graph.guard.ensure(), propertyMode: config.readProperties },
        items,
        locality,
        turn.keepsContext === true ? [...versions.values()] : [],
      );
      const output = rendered.output;
      const reviewed = await review.reviewText(output.text, { chatId, turnId, what: 'the page and blocks attached to your message' });
      if (reviewed.aborted) throw new ReviewAbortedError();
      // A denied banned-word block must be retried next time, not remembered as model context.
      // Otherwise each complete changed item becomes the new baseline for this one recipient.
      if (reviewed.denied === 0) {
        for (const key of rendered.removals) versions.delete(key);
        for (const version of rendered.updates) {
          versions.delete(contextVersionKey(version));
          versions.set(contextVersionKey(version), version);
        }
        while (versions.size > 100) versions.delete(versions.keys().next().value as string);
      }
      if (output.sentUuids.length > 0 && reviewed.denied === 0) {
        await audit.record({ kind: 'tool', chatId, turnId, tool: 'context', locality, sentUuids: output.sentUuids, hiddenCount: output.hiddenCount });
      }
      return reviewed.text;
    } catch (error) {
      // Abort on a banned-words card stops the turn; nothing may be sent without this context.
      if (error instanceof ReviewAbortedError) throw error;
      // Context is an enhancement: an unavailable graph must not reject the user's message.
      return '';
    }
  };

  const builtInPrompt = await readFile(new URL('../../../prompts/bridge-system-prompt.md', import.meta.url), 'utf8');
  const instructions = new Instructions({ file: paths.instructions, rulesFile: paths.rules, builtIn: builtInPrompt });
  const basePrompt = async ({ chatId, turnId, locality }: TurnInfo): Promise<string> => {
    if (!graph.memory) return instructions.systemPrompt();
    // "Memory sent with each message": Off sends one line saying where the page is, nothing from it.
    const memoryWords = await settings.memoryWords();
    if (memoryWords === 0) return instructions.systemPrompt(memoryOffSection(graph.memory.title));
    const memoryView = await graph.memory.view(locality);
    // Cut to the word budget and drop the ids first, so the banned-word check sees exactly what is sent.
    const memoryText = memoryForPrompt(memoryView.text, memoryWords);
    if (memoryView.sentUuids.length > 0 && memoryText !== '') {
      await audit.record({ kind: 'tool', chatId, turnId, tool: 'memory', locality, sentUuids: memoryView.sentUuids, hiddenCount: memoryView.hiddenCount });
    }
    const reviewedMemory = await review.reviewText(memoryText, { chatId, turnId, what: `your memory page "${graph.memory.title}"` });
    if (reviewedMemory.aborted) throw new ReviewAbortedError();
    return instructions.systemPrompt(memorySection(graph.memory.title, { ...memoryView, text: reviewedMemory.text }));
  };
  const systemPrompt = async (turn: TurnInfo): Promise<string> => {
    const prompt = await basePrompt(turn);
    if (turn.mode === 'worker') return `${prompt}\n\n${workerPrompt()}`;
    return prompt;
  };
  const claude = new ClaudeCliProvider({
    bin: config.claudeBin,
    cwd: paths.claudeCwd,
    runDir: paths.run,
    bridgeUrl: () => `http://127.0.0.1:${listeningPort}`,
    sessions: mcp.sessions,
    toolNames: (mode) => mcp.toolNames(mode),
    store,
    systemPrompt,
    restricted: config.claudeRestricted,
    sandbox: () => settings.sandbox(),
    contextLost: (chatId) => attachedContextByRecipient.delete(`${chatId}:claude`),
    webSearch: config.webSearch,
    renderContext,
  });
  // Looked up each time: an extension update moves its Codex, and the panel can switch source.
  const findCodex = async (): Promise<CodexStatus> => {
    const locations = await locateCodex({ home: homedir(), pathVariable: process.env.PATH, arch: process.arch, configuredBin: config.codexBin });
    return chooseCodex(locations, await settings.codexSource(), await codexInstallCommands());
  };
  const codex = new CodexCliProvider({
    bin: async () => (await findCodex()).path,
    cwd: paths.codexCwd,
    runDir: paths.run,
    bridgeUrl: () => `http://127.0.0.1:${listeningPort}`,
    sessions: mcp.sessions,
    toolNames: (mode) => mcp.toolNames(mode),
    systemPrompt,
    renderContext,
  });
  const ollama = new OllamaProvider({ url: config.ollamaUrl, contextTokens: config.ollamaContext, runner, systemPrompt, renderContext });
  const secrets = options.secrets ?? keychain;
  const apiKeys: ApiKeys = {
    list: async () => Promise.all(API_PRESETS.map(async (preset) => ({ id: preset.id, label: preset.label, keysPage: preset.keysPage, set: await secrets.has(preset.key) }))),
    save: async (providerId, key) => {
      const preset = API_PRESETS.find((candidate) => candidate.id === providerId);
      if (!preset) return 'unknown';
      if (!isPlausibleApiKey(key)) return 'invalid';
      if (!secrets.set || !(await secrets.set(preset.key, key)) || !(await secrets.has(preset.key))) return 'failed';
      apiProviders.find((provider) => provider.id === providerId)?.forgetKeyCache();
      return 'saved';
    },
    remove: async (providerId) => {
      const preset = API_PRESETS.find((candidate) => candidate.id === providerId);
      if (!preset) return 'unknown';
      if (!(await secrets.has(preset.key))) return 'removed';
      if (!secrets.remove || !(await secrets.remove(preset.key))) return 'failed';
      apiProviders.find((provider) => provider.id === providerId)?.forgetKeyCache();
      return 'removed';
    },
  };
  const apiProviders = API_PRESETS.map(
    (preset) => new ApiProvider({ preset, secrets, runner, systemPrompt, renderContext, extraModels: config.apiModels[preset.id] ?? [] }),
  );
  turnRunner = new TurnRunner({
    store,
    providers: [claude, codex, ollama, ...apiProviders, new EchoProvider()],
    audit,
    traces,
    epoch: randomUUID(),
    runDir: paths.run,
    apiTimeoutMs: async () => (await settings.apiTimeoutMinutes()) * 60_000,
    notes,
    review,
    ...(options.agentControl ? { agentControl: options.agentControl } : {}),
    // A cancelled or finished turn can't apply anything any more.
    onSettled: (chatId) => approvals.rejectAll(chatId, 'cancelled'),
  });
  const runningTurns = turnRunner;
  // One graph at a time: what was running belongs to the graph you left, so it ends here.
  graph.guard.onMove((graphName) => {
    settings.graph = graphName;
    for (const chatId of runningTurns.running()) eventLogFor(chatId).append('notice', { message: `Logseq moved to "${graphName}", so this reply was stopped.` });
    runningTurns.cancelAll();
    approvals.rejectAll(APPS_CHAT_ID, 'cancelled');
  });
  const graphIsWritable = (): boolean => graph.guard.graph !== null && config.writeGraphs.includes(graph.guard.graph);
  const { actions } = graph;
  const worker =
    actions && getBlockTool
      ? new Worker({
          file: paths.jobs,
          store,
          turns: turnRunner,
          settings,
          approvals,
          audit,
          reader: graph.reader,
          policy: graph.policy,
          ensureGraph: () => graph.guard.ensure(),
          read: (uuid, locality) => getBlockTool.run({ uuid, depth: 2 }, { locality }),
          actions,
          get writable() {
            return graphIsWritable();
          },
          aiTag: config.aiTag,
        })
      : undefined;
  const saveChatAction = actions
    ? (chat: ChatMeta): Promise<number> => {
        const turnId = randomUUID();
        const toolContext = {
          locality: 'local' as const,
          chatId: chat.id,
          turnId,
          approve: (request: ApprovalRequest) => approvals.request(chat.id, turnId, request),
          resolved: (view: ApprovalView, outcome: Outcome, detail: string) => approvals.resolved(view, outcome, detail),
          progress: (view: ApprovalView, completed: number, total: number) => approvals.progress(view, completed, total),
        };
        return saveChat(chat, store, actions, toolContext, (error) => {
          if (error) eventLogFor(chat.id).append('notice', { message: `This chat wasn't saved: ${(error as Error).message}` });
        });
      }
    : undefined;
  const server = createBridgeServer({
    port: listeningPort,
    allowedOrigins: config.allowedOrigins,
    tokens,
    store,
    turns: turnRunner,
    mcp,
    approvals,
    instructions,
    settings,
    consult,
    codex: { status: findCodex },
    apiKeys,
    ...(worker ? { worker } : {}),
    noteSearch,
    ...(saveChatAction ? { saveChat: saveChatAction } : {}),
    privacy,
    followGraph: (expectedGraph) => (expectedGraph === undefined ? graph.guard.refresh() : graph.guard.selectOpenGraph(expectedGraph)),
    graphName: () => graph.guard.graph,
    ...(graph.assets ? { graphAssets: graph.assets } : {}),
    get writable() {
      return graphIsWritable();
    },
    audit,
    editorActions,
    logsDir: paths.logs,
    memoryPage: graph.memory?.title ?? null,
  });
  return {
    server,
    turns: turnRunner,
    store,
    mcp,
    approvals,
    listen: async (requestedPort: number) => {
      listeningPort = await listen(server, requestedPort);
      // Queued requests are durable. Only resume them once the bridge can receive tool calls.
      void runningTurns.resumeQueues().catch(() => log.error('could not resume queued turns'));
      return listeningPort;
    },
  };
}
