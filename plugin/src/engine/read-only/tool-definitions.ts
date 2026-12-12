import { ToolInputError } from '../tool-runner/index.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../tool-runner/index.ts';
import type { GNode } from '../../../../core/src/graph/graph-entities.ts';
import { PluginEngineReadToolError } from './errors.ts';
import type { PluginEngineGetPageInput, PluginEngineReadOnlyToolPort, PluginEngineSearchPagesInput } from './types.ts';

function labelText(value: unknown): string {
  return String(value ?? '').replace(/[\r\n\u0000-\u001F\u007F]+/gu, ' ').trim().slice(0, 40);
}

function onlyArguments(argumentsRecord: Record<string, unknown>, allowed: readonly string[]): void {
  for (const key of Object.keys(argumentsRecord)) {
    if (!allowed.includes(key)) throw new ToolInputError(`"${key}" is not supported by this beta read tool`);
  }
}

async function readOutput(operation: () => Promise<ToolOutput>): Promise<ToolOutput> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof PluginEngineReadToolError) throw new ToolInputError(error.message);
    throw error;
  }
}

/**
 * Converts the two bounded native read methods into ordinary shared ToolDefs.
 * It constructs no ToolRunner, reader, policy, model, audit, review or event
 * sink; a future composition layer must still inject all of those controls.
 */
export type PluginEngineAppendRefFactory = (chatId: string, turnId: string, node: GNode) => string;

export function pluginEngineReadOnlyToolDefinitions(tools: PluginEngineReadOnlyToolPort, appendRef?: PluginEngineAppendRefFactory): ToolDef[] {
  if (!tools || typeof tools.getPage !== 'function' || typeof tools.searchPages !== 'function') {
    throw new Error('plugin-engine read tool definitions require the bounded read-only port');
  }
  return [
    {
      name: 'search_pages',
      kind: 'read',
      description: 'Search titles of privacy-visible pages. This beta read does not include properties, tags, assets, or internal IDs.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text to search page titles for' },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum results (default 20)' },
        },
        required: ['query'],
        additionalProperties: false,
      },
      label: (argumentsRecord) => `searching pages "${labelText(argumentsRecord.query)}"`,
      run: async (argumentsRecord, context: ToolContext): Promise<ToolOutput> => {
        onlyArguments(argumentsRecord, ['query', 'limit']);
        return readOutput(() =>
          tools.searchPages(
            { query: argumentsRecord.query as PluginEngineSearchPagesInput['query'], ...(Object.hasOwn(argumentsRecord, 'limit') ? { limit: argumentsRecord.limit as PluginEngineSearchPagesInput['limit'] } : {}) },
            { locality: context.locality },
          ),
        );
      },
    },
    {
      name: 'get_page',
      kind: 'read',
      description: 'Read a privacy-visible page outline. This beta read does not include properties, tags, assets, or internal IDs.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Exact page title (case-insensitive)' },
          depth: { type: 'integer', minimum: 1, maximum: 20, description: 'Outline depth (default 10)' },
        },
        required: ['title'],
        additionalProperties: false,
      },
      label: (argumentsRecord) => `reading page "${labelText(argumentsRecord.title)}"`,
      run: async (argumentsRecord, context: ToolContext): Promise<ToolOutput> => {
        onlyArguments(argumentsRecord, ['title', 'depth']);
        return readOutput(() =>
          tools.getPage(
            { title: argumentsRecord.title as PluginEngineGetPageInput['title'], ...(Object.hasOwn(argumentsRecord, 'depth') ? { depth: argumentsRecord.depth as PluginEngineGetPageInput['depth'] } : {}) },
            {
              locality: context.locality,
              ...(appendRef && context.chatId && context.turnId ? { appendRef: (node) => appendRef(context.chatId as string, context.turnId as string, node) } : {}),
            },
          ),
        );
      },
    },
  ];
}
