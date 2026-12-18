import { readFile } from 'node:fs/promises';
import { BRIDGE_EVENT, type BridgeEventEmitter } from '../../../../core/src/contracts/bridge-events.ts';
import { Approvals } from '../../approvals/approval-queue/index.ts';
import { ContentReview } from '../../approvals/content-review/index.ts';
import type { EventLog } from '../../chats/chat-event-log/index.ts';
import { ChatStore } from '../../chats/chat-store/index.ts';
import type { TurnRunner } from '../../chats/turn-runner/index.ts';
import { autoApproveFrom, Settings } from '../../configuration/bridge-settings/index.ts';
import { memorySaving, sendsNamesOnly } from '../../memory/memory-saving/index.ts';
import { APPS_CHAT_ID, readClientTokens } from '../../mcp/client-connections/index.ts';
import { McpEndpoint } from '../../mcp/mcp-endpoint/index.ts';
import { AuditLog } from '../../observability/audit-log/index.ts';
import { TraceLog } from '../../observability/turn-traces/index.ts';
import type { PrivacyRules } from '../../policy/privacy-levels/index.ts';
import { Instructions } from '../../prompts/custom-instructions.ts';
import { NoteSources } from '../../rag/note-sources.ts';
import { PanelNoteSearch, searchKnowledgeTool } from '../../rag/panel-note-search.ts';
import { Consult, consultTool } from '../../tools/cloud-consultation/index.ts';
import { EditorActions } from '../../tools/editor-actions.ts';
import type { OwnBlocks } from '../../tools/graph-write-tools/index.ts';
import { ToolRunner } from '../../tools/tool-runner/index.ts';
import { autoApplyMode, buildGraph, enableKnownGraphsByDefault, followPrivacy, privacyRules } from './graph-factory.ts';
import type { Graph, RuntimeOptions } from './types.ts';

/** The stages of the composition root, in the order `createRuntime` runs them. */

const MAX_REMEMBERED_AI_BLOCKS = 5_000;

/** Parts created last but used in callbacks of earlier ones; nothing calls them before the runtime is complete. */
export class RuntimeLinks {
  port: number;
  #turnRunner: TurnRunner | undefined;

  constructor(port: number) {
    this.port = port;
  }

  get turnRunner(): TurnRunner {
    if (!this.#turnRunner) throw new Error('the bridge runtime is not complete yet');

    return this.#turnRunner;
  }

  set turnRunner(turnRunner: TurnRunner) {
    this.#turnRunner = turnRunner;
  }

  eventLog(chatId: string): EventLog {
    return this.turnRunner.eventLog(chatId);
  }
}

export type RuntimeStorage = {
  store: ChatStore;
  settings: Settings;
  audit: AuditLog;
  traces: TraceLog;
  instructions: Instructions;
};

export async function openStorage({ config, paths }: RuntimeOptions): Promise<RuntimeStorage> {
  const builtIn = await readFile(new URL('../../../prompts/bridge-system-prompt.md', import.meta.url), 'utf8');
  return {
    store: new ChatStore(paths.chats),
    settings: new Settings({
      file: paths.settings,
      graph: config.graph,
      fallback: (graphName) => autoApproveFrom(autoApplyMode(config, graphName)),
    }),
    audit: new AuditLog(paths.audit),
    traces: new TraceLog(paths.traces),
    instructions: new Instructions({ file: paths.instructions, rulesFile: paths.rules, builtIn }),
  };
}

/** Blocks the AI created per chat, kept in the chat's metadata (UUIDs only). */
function ownBlocksIn(store: ChatStore): OwnBlocks {
  return {
    list: async (chatId) => new Set((await store.get(chatId))?.aiCreated ?? []),
    add: async (chatId, uuids) => {
      const meta = await store.get(chatId);
      if (!meta) return;

      const createdBlockUuids = new Set(meta.aiCreated ?? []);
      for (const uuid of uuids) createdBlockUuids.add(uuid.toLowerCase());
      await store.update(chatId, { aiCreated: [...createdBlockUuids].slice(-MAX_REMEMBERED_AI_BLOCKS) });
    },
  };
}

export type RuntimeGraph = {
  graph: Graph;
  privacy: PrivacyRules;
  notes: NoteSources;
  editorActions: EditorActions;
  /** A connected app's request reaches the plugin on the Connected apps channel. */
  appEvents: BridgeEventEmitter;
};

export async function connectGraph(
  options: RuntimeOptions,
  { store, settings }: RuntimeStorage,
  links: RuntimeLinks,
): Promise<RuntimeGraph> {
  const { config, paths } = options;

  const appEvents: BridgeEventEmitter = (type, data) => {
    links.eventLog(APPS_CHAT_ID).append(type, data);
  };

  const editorActions = new EditorActions({ appEvents, graph: (): string | null => graph.guard.graph });
  const graph: Graph =
    options.graph ??
    buildGraph(config, {
      paths,
      ownBlocks: ownBlocksIn(store),
      aiTagEnabled: () => settings.aiTagEnabled(),
      autoApprove: () => settings.saved(),
      advancedSettings: () => settings.advancedGraphTools(),
      limits: () => settings.workLimits(),
      editorActions,
      savesMemorySilently: memorySaving({
        store,
        settings,
        areNamesOnly: (uuids) => sendsNamesOnly(graph.reader, uuids),
      }),
    });
  const privacy = graph.privacy ?? followPrivacy(graph.guard, privacyRules(config, paths, graph));
  await enableKnownGraphsByDefault(graph, privacy);
  // No note index here: the panel's browser index finds notes, this re-reads them.
  const notes = new NoteSources({
    reader: graph.reader,
    policy: graph.policy,
    ensureGraph: () => graph.guard.ensureGraphOpen(),
  });
  return { graph, privacy, notes, editorActions, appEvents };
}

export type RuntimeTools = {
  approvals: Approvals;
  review: ContentReview;
  noteSearch: PanelNoteSearch;
  consult: Consult;
  runner: ToolRunner;
  mcp: McpEndpoint;
};

export function createToolServices(
  { paths }: RuntimeOptions,
  { settings, audit, graph, notes, appEvents }: RuntimeStorage & RuntimeGraph,
  links: RuntimeLinks,
): RuntimeTools {
  const approvals = new Approvals({ events: (chatId) => links.eventLog(chatId) });
  // search_knowledge asks the panel showing the chat (or, for a connected app, the plugin on
  // the Connected apps channel) to search its index.
  const noteSearch = new PanelNoteSearch({
    panelWatching: (chatId) => approvals.hasUi(chatId),
    graph: () => graph.guard.graph,
  });
  graph.tools.push(searchKnowledgeTool(noteSearch, notes, { chatId: APPS_CHAT_ID, emit: appEvents, app: true }));
  const consult = new Consult({ settings, providers: () => links.turnRunner.providers() });
  const review = createContentReview({ settings, audit, approvals }, links);
  const runner = new ToolRunner({
    budget: (chatId, turnId) => links.turnRunner.toolChars(chatId, turnId),
    tools: graph.tools,
    localOnly: [consultTool(consult, audit), ...(graph.localTools ?? [])],
    audit,
    events: (chatId) => links.eventLog(chatId),
    approvals,
    review,
  });
  const mcp = new McpEndpoint({ runner, clients: () => readClientTokens(paths.mcpClients) });
  return { approvals, review, noteSearch, consult, runner, mcp };
}

/** Global banned words: every note-bearing text a model gets passes this first (see content-review). */
function createContentReview(
  { settings, audit, approvals }: Pick<RuntimeStorage, 'settings' | 'audit'> & Pick<RuntimeTools, 'approvals'>,
  links: RuntimeLinks,
): ContentReview {
  return new ContentReview({
    words: () => settings.bannedWords(),
    request: (chatId, turnId, request) => approvals.request(chatId, turnId, request),
    resolved: (view, outcome, detail) => approvals.resolved(view, outcome, detail),
    cancel: (chatId) => void links.turnRunner.cancel(chatId),
    notice: (chatId, turnId, message) => links.eventLog(chatId).append(BRIDGE_EVENT.notice, { message }, turnId),
    audit: (entry) => audit.record(entry),
  });
}
