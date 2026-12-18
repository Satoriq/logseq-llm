import { isPage } from '../graph/graph-entities.ts';
import type { ToolDef, ToolOutput } from '../contracts/tool.ts';
import { ACCESS_PROPERTY } from '../policy/privacy-policy.ts';
import type { ReadToolDeps } from './graph-read-contracts.ts';
import { filterNames } from './graph-read-filters.ts';
import { discoveryKind, renderDiscovery, renderHits } from './graph-hit-rendering.ts';
import {
  IDS_ARG,
  MAX_CANDIDATES,
  MAX_DISCOVERY_RESULTS,
  MAX_STANDARD_RESULTS,
  PROPERTIES_ARG,
  candidateLimit,
  linesOutput,
  propertyView,
  quotedArgument,
  readRun,
  wantsIds,
} from './graph-read-request.ts';
import type { ReadRequest } from './graph-read-request.ts';
import { clipText } from './graph-read-rendering.ts';
import { objectInput, limitProperty } from './input-schema.ts';
import { displayText } from '../shared/text-format.ts';
import { argBool, argInt, argString, ToolInputError } from './tool-contracts.ts';

const STATUS_NAME = /^[A-Za-z-]+$/;
const MAX_STATUS_LABEL_CHARS = 20;
const MAX_TASK_CANDIDATES = 200;

export function listTasksTool(dependencies: ReadToolDeps): ToolDef {
  return {
    name: 'list_tasks',
    kind: 'read',
    description: 'List tasks, optionally by status (e.g. todo, doing, done).',
    inputSchema: objectInput({
      status: { type: 'string', description: 'todo, doing, done, ...' },
      limit: limitProperty(MAX_STANDARD_RESULTS),
      properties: PROPERTIES_ARG,
      include_ids: IDS_ARG,
    }),
    label: (args) =>
      args.status ? `listing ${clipText(displayText(args.status), MAX_STATUS_LABEL_CHARS)} tasks` : 'listing tasks',
    run: readRun(dependencies, async (request) => {
      const { args } = request;
      const status = argString(args, 'status', { required: false, max: 40 });

      if (status !== undefined && !STATUS_NAME.test(status)) {
        throw new ToolInputError('"status" must be a word like todo');
      }

      const limit = argInt(args, 'limit', { min: 1, max: 50, fallback: 20 });
      const taskIds = await dependencies.reader.listTasks({
        limit: MAX_TASK_CANDIDATES,
        ...(status !== undefined ? { status: status.toLowerCase() } : {}),
      });
      const tasks = await dependencies.reader.byIds(taskIds);
      const options = { limit, view: propertyView(request), includeIds: wantsIds(request) };
      return linesOutput(request, await renderHits(request, tasks, options), 'No tasks.');
    }),
  };
}

export function listPagesTool(dependencies: ReadToolDeps): ToolDef {
  return {
    name: 'list_pages',
    kind: 'read',
    description: 'List recently updated pages, or only journal pages.',
    inputSchema: objectInput({
      journal_only: { type: 'boolean' },
      limit: limitProperty(MAX_DISCOVERY_RESULTS),
      properties: PROPERTIES_ARG,
    }),
    label: (args) => (args.journal_only ? 'listing journals' : 'listing pages'),
    run: readRun(dependencies, async (request) => {
      const { args } = request;
      const journalOnly = argBool(args, 'journal_only', false);
      const limit = argInt(args, 'limit', { min: 1, max: 100, fallback: 30 });
      const pageIds = await dependencies.reader.listPages({ journalOnly, limit: candidateLimit(limit) });
      const pages = (await dependencies.reader.byIds(pageIds)).filter(isPage);
      const lines = await renderHits(request, pages, { limit, view: propertyView(request), includeIds: false });
      return linesOutput(request, lines, 'No pages.');
    }),
  };
}

export function listTagsTool(dependencies: ReadToolDeps): ToolDef {
  return {
    name: 'list_tags',
    kind: 'read',
    description: 'List tag names and their visible schemas. Results remain filtered by the privacy rules.',
    inputSchema: objectInput({ limit: limitProperty(MAX_DISCOVERY_RESULTS) }),
    label: () => 'listing tags',
    run: readRun(dependencies, async (request) => {
      const limit = argInt(request.args, 'limit', { min: 1, max: 100, fallback: 50 });
      const tagIds = await dependencies.reader.listTags({ limit: candidateLimit(limit) });
      return tagsOutput(request, { tagIds, limit, emptyText: 'No visible tags.' });
    }),
  };
}

export function searchTagsTool(dependencies: ReadToolDeps): ToolDef {
  return {
    name: 'search_tags',
    kind: 'read',
    description: 'Search tag names by word. Results remain filtered by the privacy rules.',
    inputSchema: objectInput({ query: { type: 'string' }, limit: limitProperty(MAX_STANDARD_RESULTS) }, ['query']),
    label: (args) => `searching tags ${quotedArgument(args.query)}`,
    run: readRun(dependencies, async (request) => {
      const query = argString(request.args, 'query', { required: true, max: 300 });
      const limit = argInt(request.args, 'limit', { min: 1, max: 50, fallback: 20 });
      const tagIds = (await dependencies.reader.searchTags(query)).slice(0, MAX_CANDIDATES);
      return tagsOutput(request, { tagIds, limit, emptyText: 'No matching visible tags.' });
    }),
  };
}

async function tagsOutput(
  request: ReadRequest,
  { tagIds, limit, emptyText }: { tagIds: number[]; limit: number; emptyText: string },
): Promise<ToolOutput> {
  const nodes = await request.dependencies.reader.byIds(tagIds);
  const tags = nodes.filter((node) => discoveryKind(node) === 'tag');
  return linesOutput(request, await renderDiscovery(request, tags, { limit, includeIds: false }), emptyText);
}

export function listNodesTool(dependencies: ReadToolDeps): ToolDef {
  return {
    name: 'list_nodes',
    kind: 'read',
    description:
      'List recently changed pages, blocks, tags and property nodes, optionally filtered by tag or property. This stays privacy-filtered; use normal reads for content.',
    inputSchema: objectInput({
      tags: { type: 'array', items: { type: 'string' }, description: 'Up to 10 tags, without # (all must match)' },
      properties: {
        type: 'array',
        items: { type: 'string' },
        description: 'Up to 10 property names (all must exist)',
      },
      limit: limitProperty(MAX_DISCOVERY_RESULTS),
      include_ids: IDS_ARG,
    }),
    label: () => 'listing graph nodes',
    run: readRun(dependencies, listNodes),
  };
}

async function listNodes(request: ReadRequest): Promise<ToolOutput> {
  const { args, dependencies } = request;
  const limit = argInt(args, 'limit', { min: 1, max: 100, fallback: 30 });
  const tags = filterNames(args.tags, 'tags');
  const properties = filterNames(args.properties, 'properties');
  const nodeIds = await dependencies.reader.listNodes({
    limit: candidateLimit(limit),
    ...(tags ? { tags } : {}),
    ...(properties ? { properties } : {}),
  });
  const nodes = await dependencies.reader.byIds(nodeIds);
  // `list_nodes` can include property entities. Keep the access-control property out just
  // like list/search_properties, rather than letting this broad discovery route reveal it.
  const ordinaryNodes = nodes.filter(
    (node) => discoveryKind(node) !== 'property' || node.title.toLowerCase() !== ACCESS_PROPERTY,
  );
  const lines = await renderDiscovery(request, ordinaryNodes, { limit, includeIds: wantsIds(request) });
  return linesOutput(request, lines, 'No visible nodes.');
}
