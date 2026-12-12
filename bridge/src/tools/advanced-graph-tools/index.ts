import type { AdvancedGraphTools } from '../../configuration/bridge-settings/index.ts';
import { isUuid } from '../../graph/graph-reader/index.ts';
import { rawGraphPayload, rawGraphText } from '../advanced-graph-result.ts';
import type { CliRequest } from '../logseq-cli/index.ts';
import { argBool, argInt, argString, ToolInputError } from '../tool-contracts/index.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../tool-contracts/index.ts';
import type { AdvancedGraphToolDeps } from './types.ts';

export type { AdvancedGraphToolDeps } from './types.ts';

/** Raw output stays bounded even after a user deliberately turns this capability on. */
const MAX_RAW_CHARS = 30_000;

export function advancedGraphTools(deps: AdvancedGraphToolDeps): ToolDef[] {
  const enabled = async (locality: ToolContext['locality']): Promise<boolean> => {
    const settings = await deps.settings();
    return settings.enabled && (!settings.localOnly || locality === 'local');
  };
  const requireEnabled = (settings: AdvancedGraphTools, ctx: ToolContext): void => {
    if (!settings.enabled) throw new ToolInputError('Advanced raw graph tools are off. The user can enable them in Privacy rules → Advanced raw graph access.');
    if (settings.localOnly && ctx.locality !== 'local') throw new ToolInputError('Advanced raw graph tools are limited to local models in Privacy rules.');
  };
  const run = async (command: CliRequest['command'], options: Record<string, string | number | boolean>, ctx: ToolContext): Promise<ToolOutput> => {
    // Reject an unavailable caller before even asking the CLI which graph is open.
    const settings = await deps.settings();
    requireEnabled(settings, ctx);
    await deps.ensureGraph();
    const graph = deps.graph();
    if (graph === null) throw new ToolInputError('No Logseq graph is open.');
    const result = await deps.run({ command, graph, options });
    // Privacy rules don't apply to raw output, but the global banned-words review does: the tool
    // runner checks it line by line before any of it reaches the model.
    return { text: rawGraphText(rawGraphPayload(result, MAX_RAW_CHARS)), sentUuids: [], hiddenCount: 0 };
  };

  return [
    {
      name: 'query_graph',
      kind: 'read',
      chatOnly: true,
      isEnabled: enabled,
      description:
        'Run an arbitrary read-only Datascript query against the graph. This tool is off unless the user enables Advanced raw graph access, and may be limited to local models. Unlike normal tools, it skips the privacy rules (#private, ai-access and the privacy lists), though banned words still apply; use only when the user explicitly asks for it.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'A Datascript query. It must be read-only.' },
          inputs: { type: 'string', description: 'Optional EDN inputs for the query' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      label: () => 'running an advanced graph query',
      run: async (args, ctx) => {
        const query = argString(args, 'query', { required: true, max: 20_000 }) as string;
        const inputs = argString(args, 'inputs', { required: false, max: 20_000 });
        return run(['query'], { query, ...(inputs === undefined ? {} : { inputs }) }, ctx);
      },
    },
    {
      name: 'show_graph_tree',
      kind: 'read',
      chatOnly: true,
      isEnabled: enabled,
      description:
        'Show Logseq’s raw tree view for one page or block. This tool is off unless the user enables Advanced raw graph access, and may be limited to local models. Unlike normal tools, it skips the privacy rules (#private, ai-access and the privacy lists), though banned words still apply; use only when the user explicitly asks for it.',
      inputSchema: {
        type: 'object',
        properties: {
          page: { type: 'string', description: 'Page title' },
          uuid: { type: 'string', description: 'Block uuid' },
          level: { type: 'integer', minimum: 1, maximum: 20 },
          page_hierarchy: { type: 'boolean' },
          linked_references: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      label: () => 'showing an advanced graph tree',
      run: async (args, ctx) => {
        const page = argString(args, 'page', { required: false, max: 300 });
        const uuid = argString(args, 'uuid', { required: false, max: 64 });
        if ((page === undefined) === (uuid === undefined)) throw new ToolInputError('give exactly one of "page" or "uuid"');
        if (uuid !== undefined && !isUuid(uuid)) throw new ToolInputError('"uuid" must be a block uuid');
        const level = argInt(args, 'level', { min: 1, max: 20, fallback: 10 });
        return run(
          ['show'],
          {
            ...(page === undefined ? {} : { page }),
            ...(uuid === undefined ? {} : { uuid }),
            level,
            'page-hierarchy': argBool(args, 'page_hierarchy', false),
            'linked-references': argBool(args, 'linked_references', false),
          },
          ctx,
        );
      },
    },
  ];
}
