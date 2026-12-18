import { plainOutput } from './plain-output.ts';
import { chainOf, isPage } from '../graph/graph-entities.ts';
import type { GNode } from '../graph/graph-entities.ts';
import { compareByOrder } from '../graph/block-order.ts';
import type { ToolDef, ToolOutput } from '../contracts/tool.ts';
import { isUuid } from '../shared/guards.ts';
import type { ReadToolDeps } from './graph-read-contracts.ts';
import { renderHits, renderSearchHitsWithChildren } from './graph-hit-rendering.ts';
import {
  IDS_ARG,
  MAX_CANDIDATES,
  MAX_STANDARD_RESULTS,
  PROPERTIES_ARG,
  linesOutput,
  propertyView,
  quotedArgument,
  readRun,
  wantsIds,
  withImages,
} from './graph-read-request.ts';
import type { ReadRequest } from './graph-read-request.ts';
import {
  buildTree,
  hiddenRefTargets,
  nodeIdTag,
  notFoundPage,
  propertyLines,
  renderOutline,
  tagSuffix,
  timestampLines,
  visibleOutline,
} from './graph-read-rendering.ts';
import { objectInput, blockUuid, limitProperty } from './input-schema.ts';
import { argBool, argInt, argString, ToolInputError } from './tool-contracts.ts';
import { TOOL_ERROR } from './tool-errors.ts';

/** Reads that return note text: block search, page and block outlines, backlinks. */
export function outlineTools(dependencies: ReadToolDeps): ToolDef[] {
  return [
    searchBlocksTool(dependencies),
    searchPagesTool(dependencies),
    getPageTool(dependencies),
    getBlockTool(dependencies),
    getBacklinksTool(dependencies),
  ];
}

function searchBlocksTool(dependencies: ReadToolDeps): ToolDef {
  return {
    name: 'search_blocks',
    kind: 'read',
    description:
      'Search block text. Results include breadcrumb paths, direct children, and block IDs by default so a matching question includes its answer context.',
    inputSchema: objectInput(
      {
        query: { type: 'string', description: 'Text to search for' },
        limit: limitProperty(MAX_STANDARD_RESULTS, 'Max results (default 20)'),
        properties: PROPERTIES_ARG,
        include_ids: IDS_ARG,
      },
      ['query'],
    ),
    label: (args) => `searching ${quotedArgument(args.query)}`,
    run: readRun(dependencies, searchBlocks),
  };
}

async function searchBlocks(request: ReadRequest): Promise<ToolOutput> {
  const { args, dependencies } = request;
  const query = argString(args, 'query', { required: true, max: 500 });
  const limit = argInt(args, 'limit', { min: 1, max: 50, fallback: 20 });
  const matchingIds = (await dependencies.reader.searchBlocks(query)).slice(0, MAX_CANDIDATES);
  const nodes = await dependencies.reader.byIds(matchingIds);
  const childrenByParentId = await childrenOnPagesOf(dependencies, nodes);
  const lines = await renderSearchHitsWithChildren(
    request,
    { nodes, childrenByParentId },
    { limit, view: propertyView(request), includeIds: wantsIds(request, true) },
  );
  return linesOutput(request, lines, 'No matching blocks.');
}

/** The blocks of every page that has a match, grouped by parent and in page order. */
async function childrenOnPagesOf(dependencies: ReadToolDeps, nodes: readonly GNode[]): Promise<Map<number, GNode[]>> {
  const childrenByParentId = new Map<number, GNode[]>();
  const pageIds = new Set(nodes.map((node) => node.pageId).filter((pageId): pageId is number => pageId !== null));

  for (const pageId of pageIds) {
    for (const block of await dependencies.reader.pageBlocksWithChains(pageId)) {
      if (block.parentId === null) continue;

      const children = childrenByParentId.get(block.parentId) ?? [];
      children.push(block);
      childrenByParentId.set(block.parentId, children);
    }
  }

  for (const children of childrenByParentId.values()) children.sort(compareByOrder);
  return childrenByParentId;
}

function searchPagesTool(dependencies: ReadToolDeps): ToolDef {
  return {
    name: 'search_pages',
    kind: 'read',
    description: 'Search page titles.',
    inputSchema: objectInput(
      {
        query: { type: 'string' },
        limit: limitProperty(MAX_STANDARD_RESULTS),
        properties: PROPERTIES_ARG,
      },
      ['query'],
    ),
    label: (args) => `searching pages ${quotedArgument(args.query)}`,
    run: readRun(dependencies, async (request) => {
      const { args } = request;
      const query = argString(args, 'query', { required: true, max: 300 });
      const limit = argInt(args, 'limit', { min: 1, max: 50, fallback: 20 });
      const matchingIds = (await dependencies.reader.searchPages(query)).slice(0, MAX_CANDIDATES);
      const pages = (await dependencies.reader.byIds(matchingIds)).filter(isPage);
      const lines = await renderHits(request, pages, { limit, view: propertyView(request), includeIds: false });
      return linesOutput(request, lines, 'No matching pages.');
    }),
  };
}

function getPageTool(dependencies: ReadToolDeps): ToolDef {
  return {
    name: 'get_page',
    kind: 'read',
    description:
      'Read a page outline; children are included in this result. Use include_ids:true only for an exact follow-up. ' +
      'Visible local assets may be returned as MCP images.',
    inputSchema: objectInput(
      {
        title: { type: 'string', description: 'Exact page title (case-insensitive)' },
        depth: { type: 'integer', minimum: 1, maximum: 20, description: 'Outline depth (default 10)' },
        properties: PROPERTIES_ARG,
        include_ids: IDS_ARG,
      },
      ['title'],
    ),
    label: (args) => `reading page ${quotedArgument(args.title)}`,
    run: readRun(dependencies, getPage),
  };
}

async function getPage(request: ReadRequest): Promise<ToolOutput> {
  const { args, dependencies, collector } = request;
  const title = argString(args, 'title', { required: true, max: 300 });
  const maxDepth = argInt(args, 'depth', { min: 1, max: 20, fallback: 10 });
  const page = await dependencies.reader.pageByTitle(title);
  if (!page || !collector.isVisible(page, [])) return notFoundPage(title);

  collector.markSent(page);
  const tree = buildTree(page, await dependencies.reader.pageBlocks(page.id));
  const outlineItems = visibleOutline(tree, { id: page.id, chain: [page], maxDepth }, collector);
  const includeIds = wantsIds(request);
  const pageRefs = await hiddenRefTargets(dependencies, collector, [page]);
  // The page's own properties are always shown in full: one short list, often what was asked.
  const head = [
    `Page "${page.title}"${tagSuffix(page, pageRefs)}${nodeIdTag(page, includeIds)}`,
    ...propertyLines(page, '', pageRefs),
    ...timestampLines(page, ''),
  ];
  const body = await renderOutline(request, outlineItems, { view: propertyView(request), includeIds });
  const output = collector.output([...head, ...(body.length ? body : ['(no visible blocks)'])].join('\n'));
  return withImages(request, output, [page, ...outlineItems.map((item) => item.node)]);
}

function getBlockTool(dependencies: ReadToolDeps): ToolDef {
  return {
    name: 'get_block',
    kind: 'read',
    description:
      'Read one block and its children. Use include_ids:true only for an exact follow-up. Visible local assets may be returned as MCP images.',
    inputSchema: objectInput(
      {
        uuid: blockUuid('Block uuid, e.g. from [id:...]'),
        depth: { type: 'integer', minimum: 1, maximum: 20, description: 'Child depth (default 5)' },
        properties: {
          type: 'boolean',
          description: 'Include property values of the children too (the block itself always shows them)',
        },
        include_ids: IDS_ARG,
      },
      ['uuid'],
    ),
    label: () => 'reading a block',
    run: readRun(dependencies, getBlock),
  };
}

async function getBlock(request: ReadRequest): Promise<ToolOutput> {
  const { args, dependencies, collector } = request;
  const uuid = argString(args, 'uuid', { required: true, max: 64 });
  if (!isUuid(uuid)) throw new ToolInputError(TOOL_ERROR.blockUuid);

  const depth = argInt(args, 'depth', { min: 1, max: 20, fallback: 5 });
  const node = (await dependencies.reader.byUuids([uuid]))[0];
  const notFoundBlock = plainOutput(`No block with id ${uuid}.`);
  if (!node || node.createdFromProperty !== null) return notFoundBlock;

  if (isPage(node)) {
    const properties = argBool(args, 'properties', false);
    const pageArgs = { title: node.title, depth, properties, include_ids: wantsIds(request) };
    return getPageTool(dependencies).run(pageArgs, request.toolContext);
  }

  return collector.isVisible(node, chainOf(node)) ? blockOutline(request, node, depth) : notFoundBlock;
}

async function blockOutline(request: ReadRequest, block: GNode, maxDepth: number): Promise<ToolOutput> {
  const { dependencies, collector } = request;
  const parents = chainOf(block);
  const page = parents.at(-1) as GNode;
  collector.markSent(block);
  const tree = buildTree(page, await dependencies.reader.pageBlocks(page.id));
  const children = visibleOutline(tree, { id: block.id, chain: [block, ...parents], maxDepth }, collector);
  const includeIds = wantsIds(request);
  const lines = [
    `On page "${page.title}"`,
    ...(await renderOutline(request, [{ node: block, depth: 0 }], { view: 'values', includeIds })),
    ...timestampLines(block, ''),
    ...(await renderOutline(request, children, { view: propertyView(request), includeIds, indent: '  ' })),
  ];
  return withImages(request, collector.output(lines.join('\n')), [block, ...children.map((item) => item.node)]);
}

function getBacklinksTool(dependencies: ReadToolDeps): ToolDef {
  return {
    name: 'get_backlinks',
    kind: 'read',
    description:
      'List blocks that reference a page (linked references). Results include block IDs by default for direct follow-up reads.',
    inputSchema: objectInput(
      {
        title: { type: 'string' },
        limit: limitProperty(MAX_STANDARD_RESULTS),
        properties: PROPERTIES_ARG,
        include_ids: IDS_ARG,
      },
      ['title'],
    ),
    label: (args) => `finding links to ${quotedArgument(args.title)}`,
    run: readRun(dependencies, async (request) => {
      const { args, collector } = request;
      const title = argString(args, 'title', { required: true, max: 300 });
      const limit = argInt(args, 'limit', { min: 1, max: 50, fallback: 20 });
      const page = await dependencies.reader.pageByTitle(title);
      if (!page || !collector.isVisible(page, [])) return notFoundPage(title);

      const linkingBlocks = await dependencies.reader.backlinks(page.id, MAX_CANDIDATES);
      const options = { limit, view: propertyView(request), includeIds: wantsIds(request, true) };
      const lines = await renderHits(request, linkingBlocks, options);
      return linesOutput(request, lines, `No blocks link to "${page.title}".`);
    }),
  };
}
