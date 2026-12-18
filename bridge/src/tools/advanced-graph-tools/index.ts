import { plainOutput } from '../../../../core/src/tools/plain-output.ts';
import type { AdvancedGraphTools } from '../../configuration/bridge-settings/index.ts';
import { isUuid } from '../../graph/graph-reader/index.ts';
import { objectInput, blockUuid } from '../../../../core/src/tools/input-schema.ts';
import { TOOL_ERROR } from '../../../../core/src/tools/tool-errors.ts';
import { rawGraphPayload, rawGraphText } from '../advanced-graph-result.ts';
import type { CliRequest } from '../logseq-cli/index.ts';
import { argBool, argInt, argString, ToolInputError } from '../tool-contracts/index.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../tool-contracts/index.ts';
import type { AdvancedGraphToolDeps } from './types.ts';

export type { AdvancedGraphToolDeps } from './types.ts';

/** Raw output stays bounded even after a user deliberately turns this capability on. */
const MAX_RAW_CHARS = 30_000;

const QUERY_SCHEMA: ToolDef['inputSchema'] = objectInput(
  {
    query: { type: 'string', description: 'A Datascript query. It must be read-only.' },
    inputs: { type: 'string', description: 'Optional EDN inputs for the query' },
  },
  ['query'],
);

const TREE_SCHEMA: ToolDef['inputSchema'] = objectInput({
  page: { type: 'string', description: 'Page title' },
  uuid: blockUuid('Block uuid'),
  level: { type: 'integer', minimum: 1, maximum: 20 },
  page_hierarchy: { type: 'boolean' },
  linked_references: { type: 'boolean' },
});

function requireEnabled(settings: AdvancedGraphTools, toolContext: ToolContext): void {
  if (!settings.enabled) {
    throw new ToolInputError(
      'Advanced raw graph tools are off. The user can enable them in Privacy rules → Advanced raw graph access.',
    );
  }

  if (settings.localOnly && toolContext.locality !== 'local') {
    throw new ToolInputError('Advanced raw graph tools are limited to local models in Privacy rules.');
  }
}

/** Runs allowed raw reads, and only for a caller the user's settings let in. */
class RawGraphReader {
  readonly #dependencies: AdvancedGraphToolDeps;

  constructor(dependencies: AdvancedGraphToolDeps) {
    this.#dependencies = dependencies;
  }

  async isEnabled(locality: ToolContext['locality']): Promise<boolean> {
    const settings = await this.#dependencies.settings();
    return settings.enabled && (!settings.localOnly || locality === 'local');
  }

  async run(
    { command, options }: Pick<CliRequest, 'command' | 'options'>,
    toolContext: ToolContext,
  ): Promise<ToolOutput> {
    // Reject an unavailable caller before even asking the CLI which graph is open.
    requireEnabled(await this.#dependencies.settings(), toolContext);
    await this.#dependencies.ensureGraph();
    const graph = this.#dependencies.graph();
    if (graph === null) throw new ToolInputError('No Logseq graph is open.');

    const result = await this.#dependencies.run({ command, graph, ...(options ? { options } : {}) });
    // Privacy rules don't apply to raw output, but the global banned-words review does: the tool
    // runner checks it line by line before any of it reaches the model.
    return plainOutput(rawGraphText(rawGraphPayload(result, MAX_RAW_CHARS)));
  }
}

function readTreeTarget(toolArguments: Record<string, unknown>): { page: string } | { uuid: string } {
  const page = argString(toolArguments, 'page', { required: false, max: 300 });
  const uuid = argString(toolArguments, 'uuid', { required: false, max: 64 });

  if ((page === undefined) === (uuid === undefined)) {
    throw new ToolInputError('give exactly one of "page" or "uuid"');
  }

  if (uuid === undefined) return { page: page as string };
  if (!isUuid(uuid)) throw new ToolInputError(TOOL_ERROR.blockUuid);

  return { uuid };
}

function queryGraphTool(rawGraph: RawGraphReader): ToolDef {
  return {
    name: 'query_graph',
    kind: 'read',
    chatOnly: true,
    isEnabled: (locality) => rawGraph.isEnabled(locality),
    description:
      'Run an arbitrary read-only Datascript query against the graph. This tool is off unless the user enables Advanced raw graph access, and may be limited to local models. Unlike normal tools, it skips the privacy rules (#private, ai-access and the privacy lists), though banned words still apply; use only when the user explicitly asks for it.',
    inputSchema: QUERY_SCHEMA,
    label: () => 'running an advanced graph query',
    run: async (toolArguments, toolContext) => {
      const query = argString(toolArguments, 'query', { required: true, max: 20_000 });
      const inputs = argString(toolArguments, 'inputs', { required: false, max: 20_000 });
      const options = { query, ...(inputs === undefined ? {} : { inputs }) };
      return rawGraph.run({ command: ['query'], options }, toolContext);
    },
  };
}

function showGraphTreeTool(rawGraph: RawGraphReader): ToolDef {
  return {
    name: 'show_graph_tree',
    kind: 'read',
    chatOnly: true,
    isEnabled: (locality) => rawGraph.isEnabled(locality),
    description:
      'Show Logseq’s raw tree view for one page or block. This tool is off unless the user enables Advanced raw graph access, and may be limited to local models. Unlike normal tools, it skips the privacy rules (#private, ai-access and the privacy lists), though banned words still apply; use only when the user explicitly asks for it.',
    inputSchema: TREE_SCHEMA,
    label: () => 'showing an advanced graph tree',
    run: async (toolArguments, toolContext) => {
      const options = {
        ...readTreeTarget(toolArguments),
        level: argInt(toolArguments, 'level', { min: 1, max: 20, fallback: 10 }),
        'page-hierarchy': argBool(toolArguments, 'page_hierarchy', false),
        'linked-references': argBool(toolArguments, 'linked_references', false),
      };
      return rawGraph.run({ command: ['show'], options }, toolContext);
    },
  };
}

export function advancedGraphTools(dependencies: AdvancedGraphToolDeps): ToolDef[] {
  const rawGraph = new RawGraphReader(dependencies);
  return [queryGraphTool(rawGraph), showGraphTreeTool(rawGraph)];
}
