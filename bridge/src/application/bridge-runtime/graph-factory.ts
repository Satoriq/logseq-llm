import { log } from '../../observability/bridge-logger/index.ts';
import { measurements } from '../../tools/logseq-cli/diagnostics.ts';
import type { WorkLimits } from '../../../../core/src/contracts/work-limits.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { AutoApplyMode, BridgeConfig, DataPaths } from '../../configuration/bridge-configuration/index.ts';
import type { AdvancedGraphTools, AutoApprove } from '../../configuration/bridge-settings/index.ts';
import { GraphAssets } from '../../graph/graph-assets/index.ts';
import { graphNamesFromList } from '../../graph/graph-list-utils.ts';
import { GraphReader } from '../../graph/graph-reader/index.ts';
import { MemoryPage } from '../../memory/memory-page/index.ts';
import { readMemoryTool } from '../../memory/read-memory-tool.ts';
import { AuditLog } from '../../observability/audit-log/index.ts';
import { PrivacyRules } from '../../policy/privacy-levels/index.ts';
import { Policy } from '../../policy/privacy-policy/index.ts';
import { parseRules } from '../../policy/privacy-rules/index.ts';
import { advancedGraphTools } from '../../tools/advanced-graph-tools/index.ts';
import type { EditorActions } from '../../tools/editor-actions.ts';
import { editorTools } from '../../tools/editor-tools/index.ts';
import { GraphGuard, readTools } from '../../tools/graph-read-tools.ts';
import type { GraphGuardPort } from '../../tools/graph-read-tools.ts';
import { graphWrites } from '../../tools/graph-write-tools/index.ts';
import type { OwnBlocks, WriteToolDeps } from '../../tools/graph-write-tools/index.ts';
import { LogseqCli } from '../../tools/logseq-cli/index.ts';
import type { ToolDef } from '../../tools/tool-contracts/index.ts';
import type { Graph } from './types.ts';

/** Wires config → graph backend → reader → policy → tools. Shared by `start`, `tool` and `check-claude`. */

export type GraphOptions = {
  limits?: () => Promise<WorkLimits>;
  /** Adds the write tools, which need the run dir and the audit log. */
  paths?: DataPaths;
  aiTagEnabled?: () => Promise<boolean>;
  ownBlocks?: OwnBlocks;
  autoApprove?: () => Promise<AutoApprove | null>;
  advancedSettings?: () => Promise<AdvancedGraphTools>;
  editorActions?: EditorActions;
  savesMemorySilently?: NonNullable<WriteToolDeps['memory']>['savesSilently'];
};

type ReadServices = Pick<Graph, 'cli' | 'reader' | 'policy' | 'guard' | 'memory'> & {
  assets: GraphAssets;
  ensureGraph: () => Promise<void>;
};

const ADVANCED_TOOLS_OFF: AdvancedGraphTools = { enabled: false, localOnly: false };

export function privacyRules(
  config: BridgeConfig,
  paths: DataPaths,
  { policy, memory }: Pick<Graph, 'policy' | 'memory'>,
): PrivacyRules {
  return new PrivacyRules({
    file: paths.privacy,
    policy,
    fixed: config.policy.deny.length + config.policy.allow.length,
    changed: () => memory?.invalidate(),
    writeGraphs: config.writeGraphs,
  });
}

/** The panel's lists are per graph: whichever graph the CLI reads, its lists are in force. */
export function followPrivacy(guard: GraphGuardPort, privacy: PrivacyRules): PrivacyRules {
  privacy.useGraph(guard.graph);
  guard.onMove((graphName) => privacy.useGraph(graphName));
  return privacy;
}

/** New installations begin with every known graph enabled; a setting-page removal becomes durable. */
export async function enableKnownGraphsByDefault(graph: Graph, privacy: PrivacyRules): Promise<void> {
  if (privacy.hasWriteGraphChoice) return;

  const listed = await graph.cli.runDiagnostic(['graph', 'list']);
  if (!listed.ok) return;

  const names = graphNamesFromList(listed.stdout);
  if (names.length > 0) await privacy.setWriteGraphs(names);
}

export function autoApplyMode(config: BridgeConfig, graph: string | null): AutoApplyMode {
  return graph !== null ? (config.autoApply[graph] ?? 'none') : 'none';
}

function readServices(config: BridgeConfig, options: GraphOptions): ReadServices {
  const cli = new LogseqCli({
    bin: config.logseqBin,
    writeGraphs: config.writeGraphs,
    timeoutMs: config.cliTimeoutMs,
    limits: options.limits,
    concurrency: config.cliConcurrency,
  });
  const reader: GraphPort<GNode, PropertyInfo> = new GraphReader({
    run: (request) => cli.run(request),
    graph: config.graph,
  });
  const guard: GraphGuardPort = new GraphGuard({
    graph: config.graph,
    serverList: () => cli.serverList(),
    registered: async (name) => {
      const list = await cli.runDiagnostic(['graph', 'list']);
      const names = list.ok ? graphNamesFromList(list.stdout, Infinity) : [];
      const found = names.includes(name);
      log.warn(
        `Graph discovery fallback · ${measurements(list, false)} registered=${names.length} selected=${found ? 'found' : 'missing'}`,
      );
      return found;
    },
  });
  const policy = new Policy({ deny: parseRules(config.policy.deny), allow: parseRules(config.policy.allow) });
  return { cli, reader, policy, guard, assets: new GraphAssets(), ensureGraph: () => guard.ensureGraphOpen() };
}

function graphReadTools(config: BridgeConfig, services: ReadServices, options: GraphOptions): ToolDef[] {
  const { cli, reader, policy, guard, assets, ensureGraph } = services;
  return [
    ...readTools({
      reader,
      policy,
      ensureGraph,
      propertyMode: config.readProperties,
      assetImages: (nodes) => assets.imagesFor(guard.graph, nodes),
    }),
    ...editorTools({ reader, policy, ensureGraph }),
    ...advancedGraphTools({
      run: (request) => cli.run(request),
      graph: () => guard.graph,
      ensureGraph,
      settings: options.advancedSettings ?? (() => Promise.resolve(ADVANCED_TOOLS_OFF)),
    }),
  ];
}

function memoryPage(config: BridgeConfig, tools: readonly ToolDef[]): MemoryPage | undefined {
  const { memoryPage: title } = config;
  if (!title) return undefined;

  const getPageTool = tools.find((tool) => tool.name === 'get_page') as ToolDef;
  return new MemoryPage({
    title,
    read: (locality, toolChars) => getPageTool.run({ title, depth: 2, include_ids: true }, { locality, toolChars }),
  });
}

function writeServices(
  config: BridgeConfig,
  services: ReadServices,
  options: GraphOptions & { paths: DataPaths },
): ReturnType<typeof graphWrites> {
  const { cli, reader, policy, guard, memory, ensureGraph } = services;
  const { paths, autoApprove, ownBlocks, editorActions, savesMemorySilently } = options;
  return graphWrites({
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
    aiTag: config.aiTag,
    ...(options.aiTagEnabled ? { aiTagEnabled: options.aiTagEnabled } : {}),
    ...(autoApprove ? { autoApprove } : {}),
    ...(ownBlocks ? { own: ownBlocks } : {}),
    ...(memory
      ? {
          memory: {
            title: memory.title,
            invalidate: () => memory.invalidate(),
            ...(savesMemorySilently ? { savesSilently: savesMemorySilently } : {}),
          },
        }
      : {}),
    ...(editorActions ? { editorActions } : {}),
  });
}

export function buildGraph(config: BridgeConfig, options: GraphOptions = {}): Graph {
  const reads = readServices(config, options);
  const readers = graphReadTools(config, reads, options);
  const memory = memoryPage(config, readers);
  const tools = memory ? [...readers, readMemoryTool(memory)] : readers;
  const services: ReadServices = { ...reads, ...(memory ? { memory } : {}) };
  const { cli, reader, policy, guard, assets } = services;
  guard.onMove((graphName) => {
    reader.useGraph(graphName);
    assets.clear();
    memory?.invalidate();
  });
  const graph: Graph = { cli, reader, policy, guard, tools, assets, ...(memory ? { memory } : {}) };
  const { paths } = options;
  if (!paths) return graph;

  const privacy = followPrivacy(guard, privacyRules(config, paths, services));
  const { tools: writeTools, actions, localTools } = writeServices(config, services, { ...options, paths });
  return { ...graph, tools: [...tools, ...writeTools], actions, localTools, privacy };
}
