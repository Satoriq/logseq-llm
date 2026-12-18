import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import { ToolInputError } from '../tool-runner/index.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../tool-runner/index.ts';
import type { GNode } from '../../../../core/src/graph/graph-entities.ts';
import { PluginEngineReadToolError } from './errors.ts';
import type { PluginEngineGetPageInput, PluginEngineReadOnlyToolPort, PluginEngineSearchPagesInput } from './types.ts';
import { MAX_QUOTED_TEXT_CHARS } from '../../../../core/src/shared/text-limits.ts';
import { displayText } from '../../../../core/src/shared/text-format.ts';

const CONTROL_CHARACTER_RUN = /(?:(?![\u0080-\u009F])\p{Cc})+/gu;

function labelText(value: unknown): string {
  return displayText(value).replace(CONTROL_CHARACTER_RUN, ' ').trim().slice(0, MAX_QUOTED_TEXT_CHARS);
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

function searchPagesDefinition(tools: PluginEngineReadOnlyToolPort): ToolDef {
  return {
    name: 'search_pages',
    kind: 'read',
    description:
      'Search titles of privacy-visible pages. This beta read does not include properties, tags, assets, or internal IDs.',
    inputSchema: objectInput(
      {
        query: { type: 'string', description: 'Text to search page titles for' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum results (default 20)' },
      },
      ['query'],
    ),
    label: (argumentsRecord) => `searching pages "${labelText(argumentsRecord.query)}"`,
    run: async (argumentsRecord, context: ToolContext): Promise<ToolOutput> => {
      onlyArguments(argumentsRecord, ['query', 'limit']);
      // The port validates every field itself.
      const input = argumentsRecord as PluginEngineSearchPagesInput;
      return readOutput(() => tools.searchPages(input, { locality: context.locality }));
    },
  };
}

function getPageDefinition(tools: PluginEngineReadOnlyToolPort, appendRef?: PluginEngineAppendRefFactory): ToolDef {
  return {
    name: 'get_page',
    kind: 'read',
    description:
      'Read a privacy-visible page outline. This beta read does not include properties, tags, assets, or internal IDs.',
    inputSchema: objectInput(
      {
        title: { type: 'string', description: 'Exact page title (case-insensitive)' },
        depth: { type: 'integer', minimum: 1, maximum: 20, description: 'Outline depth (default 10)' },
      },
      ['title'],
    ),
    label: (argumentsRecord) => `reading page "${labelText(argumentsRecord.title)}"`,
    run: async (argumentsRecord, context: ToolContext): Promise<ToolOutput> => {
      onlyArguments(argumentsRecord, ['title', 'depth']);
      const { locality, chatId, turnId } = context;
      const handles =
        appendRef && chatId && turnId ? { appendRef: (node: GNode) => appendRef(chatId, turnId, node) } : {};
      const input = argumentsRecord as PluginEngineGetPageInput;
      return readOutput(() => tools.getPage(input, { locality, ...handles }));
    },
  };
}

export function pluginEngineReadOnlyToolDefinitions(
  tools: PluginEngineReadOnlyToolPort,
  appendRef?: PluginEngineAppendRefFactory,
): ToolDef[] {
  if (!tools || typeof tools.getPage !== 'function' || typeof tools.searchPages !== 'function') {
    throw new Error('plugin-engine read tool definitions require the bounded read-only port');
  }

  return [searchPagesDefinition(tools), getPageDefinition(tools, appendRef)];
}
