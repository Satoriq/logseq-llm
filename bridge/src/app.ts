import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { Approvals } from './approvals.ts';
import type { ApprovalRequest, ApprovalView, Outcome } from './approvals.ts';
import { AuditLog } from './audit.ts';
import type { Tokens } from './auth.ts';
import { ChatStore } from './chats/store.ts';
import { TurnRunner } from './chats/turns.ts';
import { saveChat } from './chats/save.ts';
import type { ChatMeta } from './chats/store.ts';
import { writeFileAtomic } from './config.ts';
import type { AutoApplyMode, BridgeConfig, DataPaths } from './config.ts';
import { GraphReader } from './graph/reader.ts';
import { createBridgeServer, listen } from './http/server.ts';
import { APPS_CHAT_ID, readClientTokens } from './mcp/clients.ts';
import { McpEndpoint } from './mcp/endpoint.ts';
import { Consult, consultTool } from './tools/consult.ts';
import { ToolRunner } from './tools/runner.ts';
import type { TurnInfo } from './providers/types.ts';
import { Policy } from './policy/policy.ts';
import { parseRules } from './policy/rules.ts';
import { ClaudeCliProvider } from './providers/claude-cli.ts';
import { keychain } from './keychain.ts';
import type { Secrets } from './keychain.ts';
import { API_PRESETS, ApiProvider } from './providers/api.ts';
import { OllamaProvider } from './providers/ollama.ts';
import { autoApproveFrom, Settings } from './settings.ts';
import { Voice, VOICE_CHAT_ID, voicePrompt } from './voice.ts';
import { INBOX_CHAT_ID, Worker, workerPrompt } from './worker.ts';
import type { AutoApprove } from './settings.ts';
import { EchoProvider } from './providers/echo.ts';
import { LogseqCli } from './tools/cli.ts';
import { GraphGuard, readTools } from './tools/read.ts';
import { Instructions } from './instructions.ts';
import { MemoryPage, memorySection } from './memory.ts';
import type { ToolDef } from './tools/registry.ts';
import { graphWrites } from './tools/write.ts';
import type { GraphActions, OwnBlocks } from './tools/write.ts';

/** Wires config → CLI → reader → policy → tools. Shared by `start`, `tool` and `check-claude`. */
export type Graph = {
  cli: LogseqCli;
  reader: GraphReader;
  policy: Policy;
  guard: GraphGuard;
  tools: ToolDef[];
  /** The AI's memory page (config "memoryPage"); absent = no memory. */
  memory?: MemoryPage;
  /** Saving a chat and posting a reply. Absent when writes aren't wired. */
  actions?: GraphActions;
};

function autoApplyMode(config: BridgeConfig): AutoApplyMode {
  return config.graph !== null ? (config.autoApply[config.graph] ?? 'none') : 'none';
}

/** With `paths`, the write tools are included too (they need the run dir and the audit log). */
export function buildGraph(config: BridgeConfig, paths?: DataPaths, own?: OwnBlocks, autoApprove?: () => Promise<AutoApprove | null>): Graph {
  const cli = new LogseqCli({ bin: config.logseqBin, writeGraphs: config.writeGraphs, timeoutMs: config.cliTimeoutMs, concurrency: config.cliConcurrency });
  const reader = new GraphReader({ run: (req) => cli.run(req), graph: config.graph });
  const policy = new Policy({ deny: parseRules(config.policy.deny), allow: parseRules(config.policy.allow) });
  const guard = new GraphGuard({ graph: config.graph, serverList: () => cli.serverList() });
  const ensureGraph = (): Promise<void> => guard.ensure();
  const tools = readTools({ reader, policy, ensureGraph, propertyMode: config.readProperties });
  const getPage = tools.find((t) => t.name === 'get_page') as ToolDef;
  const memory = config.memoryPage
    ? new MemoryPage({ title: config.memoryPage, read: (locality) => getPage.run({ title: config.memoryPage as string, depth: 2 }, { locality }) })
    : undefined;
  const writes = paths
    ? graphWrites({
        run: (req) => cli.run(req),
        reader,
        policy,
        ensureGraph,
        graph: config.graph,
        writeGraphs: config.writeGraphs,
        runDir: paths.run,
        audit: new AuditLog(paths.audit),
        autoApply: autoApplyMode(config),
        ...(autoApprove ? { autoApprove } : {}),
        aiTag: config.aiTag,
        ...(own ? { own } : {}),
        ...(memory ? { memory } : {}),
      })
    : null;
  if (writes) tools.push(...writes.tools);
  return { cli, reader, policy, guard, tools, ...(memory ? { memory } : {}), ...(writes ? { actions: writes.actions } : {}) };
}

export type Runtime = {
  server: Server;
  turns: TurnRunner;
  store: ChatStore;
  mcp: McpEndpoint;
  approvals: Approvals;
  /** Listens on 127.0.0.1:<port> (0 = any free port) and returns the port. */
  listen: (port: number) => Promise<number>;
};

export async function createRuntime(opts: { config: BridgeConfig; paths: DataPaths; tokens: Tokens; graph?: Graph; secrets?: Secrets }): Promise<Runtime> {
  const { config, paths, tokens } = opts;
  const store = new ChatStore(paths.chats);
  // Blocks the AI created per chat, kept in the chat's metadata (UUIDs only).
  const own: OwnBlocks = {
    list: async (chatId) => new Set((await store.get(chatId))?.aiCreated ?? []),
    add: async (chatId, uuids) => {
      const meta = await store.get(chatId);
      if (!meta) return;
      const set = new Set(meta.aiCreated ?? []);
      for (const u of uuids) set.add(u.toLowerCase());
      await store.update(chatId, { aiCreated: [...set].slice(-5000) });
    },
  };
  const settings = new Settings({ file: paths.settings, graph: config.graph, fallback: autoApproveFrom(autoApplyMode(config)) });
  const graph = opts.graph ?? buildGraph(config, paths, own, () => settings.saved());
  const audit = new AuditLog(paths.audit);
  let port = config.port;
  let turns: TurnRunner | undefined;
  const events = (chatId: string) => (turns as TurnRunner).eventLog(chatId);
  const approvals = new Approvals({ events });
  await store.ensure(APPS_CHAT_ID, 'Connected apps');
  await store.ensure(VOICE_CHAT_ID, 'Voice');
  await store.ensure(INBOX_CHAT_ID, 'Inbox');
  // Its own file, so the voice helper never holds the panel's token.
  await writeFileAtomic(paths.voiceToken, tokens.voice);
  const consult = new Consult({ settings, providers: () => turns?.providers() ?? [] });
  const runner = new ToolRunner({ tools: graph.tools, localOnly: [consultTool(consult, audit)], audit, events, approvals });
  const mcp = new McpEndpoint({ runner, clients: () => readClientTokens(paths.mcpClients) });

  const getBlock = graph.tools.find((t) => t.name === 'get_block');
  const renderContext = async (uuids: string[], { chatId, turnId, locality }: TurnInfo): Promise<string> => {
    if (!getBlock) return '';
    const parts: string[] = [];
    for (const uuid of uuids.slice(0, 20)) {
      try {
        const out = await getBlock.run({ uuid, depth: 3 }, { locality });
        if (out.sentUuids.length === 0) continue;
        parts.push(out.text);
        await audit.record({ kind: 'tool', chatId, turnId, tool: 'context', locality, sentUuids: out.sentUuids, hiddenCount: out.hiddenCount });
      } catch {
        // A context block that can't be read is simply left out.
      }
    }
    return parts.join('\n\n');
  };

  const builtIn = await readFile(new URL('../prompts/claude-system.md', import.meta.url), 'utf8');
  const instructions = new Instructions({ file: paths.instructions, rulesFile: paths.rules, builtIn });
  const basePrompt = async ({ chatId, turnId, locality }: TurnInfo): Promise<string> => {
    if (!graph.memory) return instructions.systemPrompt();
    const view = await graph.memory.view(locality);
    if (view.sentUuids.length > 0) {
      await audit.record({ kind: 'tool', chatId, turnId, tool: 'memory', locality, sentUuids: view.sentUuids, hiddenCount: view.hiddenCount });
    }
    return instructions.systemPrompt(memorySection(graph.memory.title, view));
  };
  const systemPrompt = async (turn: TurnInfo): Promise<string> => {
    const prompt = await basePrompt(turn);
    if (turn.mode === 'worker') return `${prompt}\n\n${workerPrompt()}`;
    if (turn.mode !== 'voice') return prompt;
    const now = new Date();
    const journal = await graph.reader.journalByDay(now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate()).catch(() => null);
    return `${prompt}\n\n${voicePrompt(journal?.title ?? null)}`;
  };
  const claude = new ClaudeCliProvider({
    bin: config.claudeBin,
    cwd: paths.claudeCwd,
    runDir: paths.run,
    bridgeUrl: () => `http://127.0.0.1:${port}`,
    sessions: mcp.sessions,
    toolNames: (mode) => mcp.toolNames(mode),
    store,
    systemPrompt,
    restricted: config.claudeRestricted,
    webSearch: config.webSearch,
    renderContext,
    turnTimeoutMs: 15 * 60_000,
  });
  const ollama = new OllamaProvider({ url: config.ollamaUrl, contextTokens: config.ollamaContext, runner, systemPrompt, renderContext });
  const apis = API_PRESETS.map(
    (preset) => new ApiProvider({ preset, secrets: opts.secrets ?? keychain, runner, systemPrompt, renderContext, extraModels: config.apiModels[preset.id] ?? [] }),
  );
  turns = new TurnRunner({
    store,
    providers: [claude, ollama, ...apis, new EchoProvider()],
    audit,
    epoch: randomUUID(),
    // A cancelled or finished turn can't apply anything any more.
    onSettled: (chatId) => approvals.rejectAll(chatId, 'cancelled'),
  });
  const voice = new Voice({ store, turns, settings });
  const writable = config.graph !== null && config.writeGraphs.includes(config.graph);
  const { actions } = graph;
  const worker =
    actions && getBlock
      ? new Worker({
          file: paths.jobs,
          store,
          turns,
          settings,
          audit,
          reader: graph.reader,
          policy: graph.policy,
          ensureGraph: () => graph.guard.ensure(),
          read: (uuid, locality) => getBlock.run({ uuid, depth: 2 }, { locality }),
          actions,
          approvals,
          writable,
          aiTag: config.aiTag,
        })
      : undefined;
  const save = actions
    ? (chat: ChatMeta): Promise<number> => {
        const turnId = randomUUID();
        const ctx = {
          locality: 'local' as const,
          chatId: chat.id,
          turnId,
          approve: (req: ApprovalRequest) => approvals.request(chat.id, turnId, req),
          resolved: (view: ApprovalView, outcome: Outcome, detail: string) => approvals.resolved(view, outcome, detail),
          progress: (view: ApprovalView, done: number, total: number) => approvals.progress(view, done, total),
        };
        return saveChat(chat, store, actions, ctx, (err) => {
          if (err) events(chat.id).append('notice', { message: `This chat wasn't saved: ${(err as Error).message}` });
        });
      }
    : undefined;
  const server = createBridgeServer({ port, allowedOrigins: config.allowedOrigins, tokens, store, turns, mcp, approvals, instructions, settings, consult, voice, ...(worker ? { worker } : {}), ...(save ? { saveChat: save } : {}), writable, audit, memoryPage: graph.memory?.title ?? null });
  return {
    server,
    turns,
    store,
    mcp,
    approvals,
    listen: async (p: number) => {
      port = await listen(server, p);
      return port;
    },
  };
}
