import { chainOf, isPage } from '../graph/graph-entities.ts';
import type { GNode } from '../graph/graph-entities.ts';
import { isUuid } from '../graph/graph-query.ts';
import { ACCESS_PROPERTY } from '../policy/privacy-policy.ts';
import { HIDDEN_MARK } from '../policy/privacy-redaction.ts';
import { canSet, resolveProperty, typeLabel } from '../graph/graph-properties.ts';
import type { PropertyView, ReadToolDeps } from './graph-read-contracts.ts';
import { GraphReadCollector, buildTree, clipText, discoveryKind, filterNames, hiddenRefTargets, inRange, nodeIdTag, notFoundPage, propertyLines, renderDiscovery, renderGraphHitLines, renderHits, renderOutline, renderSearchHitsWithChildren, tagSuffix, timestampLines, valueText, visibleGraphItems, visibleOutline } from './graph-read-rendering.ts';
import { argBool, argInt, argString, ToolInputError } from './tool-contracts.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../contracts/tool.ts';

/**
 * Read-only graph tools. Every result passes through the privacy filter for the
 * requester's locality before the model sees it:
 * - hidden blocks are dropped together with everything under them;
 * - references to hidden pages/blocks inside visible text become "[hidden]";
 * - a hidden page answers exactly like a page that doesn't exist;
 * - property values that link to hidden pages/blocks become "[hidden]".
 *
 * Properties: the bridge always reads them (the privacy rules need them), but by default the
 * model only sees their names on each block, "(props: priority, deadline)". It asks for values
 * with properties:true, or uses find_by_property / list_properties. Config "readProperties".
 */

export type { PropertyMode, ReadToolDeps } from './graph-read-contracts.ts';
export { tagSuffix, valueText };

const PROPERTIES_ARG = {
  type: 'boolean',
  description: 'Include property values ("key:: value" under each block). Default: only property names.',
} as const;

/** UUIDs are useful only as a handle for a follow-up read or an exact edit, not ordinary reading. */
const IDS_ARG = {
  type: 'boolean',
  description: 'Add block IDs for an exact follow-up; default false except search results.',
} as const;

export function readTools(deps: ReadToolDeps): ToolDef[] {
  const viewFor = (argumentsRecord: Record<string, unknown>): PropertyView => (argBool(argumentsRecord, 'properties', false) ? 'values' : (deps.propertyMode ?? 'names'));
  const idsFor = (argumentsRecord: Record<string, unknown>, fallback = false): boolean => argBool(argumentsRecord, 'include_ids', fallback);
  const withImages = async (output: ToolOutput, nodes: readonly GNode[], toolContext: ToolContext): Promise<ToolOutput> => {
    if (!toolContext.imageOutput || !deps.assetImages) return output;
    const images = await deps.assetImages(nodes).catch(() => []);
    return images.length > 0 ? { ...output, images } : output;
  };
  const withGraph = (toolOperation: (argumentsRecord: Record<string, unknown>, toolContext: ToolContext) => Promise<ToolOutput>) =>
    async (argumentsRecord: Record<string, unknown>, toolContext: ToolContext): Promise<ToolOutput> => {
      await deps.ensureGraph();
      return toolOperation(argumentsRecord, toolContext);
    };

  const getPage = withGraph(async (argumentsRecord, toolContext) => {
    const title = argString(argumentsRecord, 'title', { required: true, max: 300 }) as string;
    const depth = argInt(argumentsRecord, 'depth', { min: 1, max: 20, fallback: 10 });
    const collector = new GraphReadCollector(deps.policy, toolContext.locality);
    const page = await deps.reader.pageByTitle(title);
    if (!page || !collector.visible(page, [])) return notFoundPage(title);
    collector.use(page);
    const tree = buildTree(page, await deps.reader.pageBlocks(page.id));
    const outlineItems = visibleOutline(tree, page.id, [page], collector, depth);
    const view = viewFor(argumentsRecord);
    const includeIds = idsFor(argumentsRecord);
    const pageRefs = await hiddenRefTargets(deps, collector, [page]);
    // The page's own properties are always shown in full: one short list, often what was asked.
    const head = [`Page "${page.title}"${tagSuffix(page, pageRefs)}${nodeIdTag(page, includeIds)}`, ...propertyLines(page, '', pageRefs), ...timestampLines(page, '')];
    const body = await renderOutline(deps, collector, outlineItems, view, '', includeIds);
    return withImages(collector.output([...head, ...(body.length ? body : ['(no visible blocks)'])].join('\n')), [page, ...outlineItems.map((item) => item.node)], toolContext);
  });

  return [
    {
      name: 'search_blocks',
      kind: 'read',
      description: 'Search block text. Results include breadcrumb paths, direct children, and block IDs by default so a matching question includes its answer context.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text to search for' },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Max results (default 20)' },
          properties: PROPERTIES_ARG,
          include_ids: IDS_ARG,
        },
        required: ['query'],
        additionalProperties: false,
      },
      label: (argumentsRecord) => `searching "${clipText(String(argumentsRecord.query ?? ''), 40)}"`,
      run: withGraph(async (argumentsRecord, toolContext) => {
        const query = argString(argumentsRecord, 'query', { required: true, max: 500 }) as string;
        const limit = argInt(argumentsRecord, 'limit', { min: 1, max: 50, fallback: 20 });
        const collector = new GraphReadCollector(deps.policy, toolContext.locality);
        const matchingIds = (await deps.reader.searchBlocks(query)).slice(0, 200);
        const matchingNodes = await deps.reader.byIds(matchingIds);
        const childrenByParentId = new Map<number, GNode[]>();
        const pageIds = [...new Set(matchingNodes.map((node) => node.pageId).filter((pageId): pageId is number => pageId !== null))];
        for (const pageId of pageIds) {
          for (const block of await deps.reader.pageBlocksWithChains(pageId)) {
            if (block.parentId === null) continue;
            const children = childrenByParentId.get(block.parentId) ?? [];
            children.push(block);
            childrenByParentId.set(block.parentId, children);
          }
        }
        for (const children of childrenByParentId.values()) {
          children.sort((first, second) => (first.order < second.order ? -1 : first.order > second.order ? 1 : first.id - second.id));
        }
        const lines = await renderSearchHitsWithChildren(deps, collector, matchingNodes, limit, viewFor(argumentsRecord), idsFor(argumentsRecord, true), childrenByParentId);
        return collector.output(lines.length ? lines.join('\n') : 'No matching blocks.');
      }),
    },
    {
      name: 'search_pages',
      kind: 'read',
      description: 'Search page titles.',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50 }, properties: PROPERTIES_ARG },
        required: ['query'],
        additionalProperties: false,
      },
      label: (argumentsRecord) => `searching pages "${clipText(String(argumentsRecord.query ?? ''), 40)}"`,
      run: withGraph(async (argumentsRecord, toolContext) => {
        const query = argString(argumentsRecord, 'query', { required: true, max: 300 }) as string;
        const limit = argInt(argumentsRecord, 'limit', { min: 1, max: 50, fallback: 20 });
        const collector = new GraphReadCollector(deps.policy, toolContext.locality);
        const nodes = (await deps.reader.byIds((await deps.reader.searchPages(query)).slice(0, 200))).filter(isPage);
        const lines = await renderHits(deps, collector, nodes, limit, viewFor(argumentsRecord), false);
        return collector.output(lines.length ? lines.join('\n') : 'No matching pages.');
      }),
    },
    {
      name: 'get_page',
      kind: 'read',
      description:
        'Read a page outline; children are included in this result. Use include_ids:true only for an exact follow-up. ' +
        'Visible local assets may be returned as MCP images.',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'Exact page title (case-insensitive)' },
          depth: { type: 'integer', minimum: 1, maximum: 20, description: 'Outline depth (default 10)' },
          properties: PROPERTIES_ARG,
          include_ids: IDS_ARG,
        },
        required: ['title'],
        additionalProperties: false,
      },
      label: (argumentsRecord) => `reading page "${clipText(String(argumentsRecord.title ?? ''), 40)}"`,
      run: getPage,
    },
    {
      name: 'get_block',
      kind: 'read',
      description: 'Read one block and its children. Use include_ids:true only for an exact follow-up. Visible local assets may be returned as MCP images.',
      inputSchema: {
        type: 'object',
        properties: {
          uuid: { type: 'string', description: 'Block uuid, e.g. from [id:...]' },
          depth: { type: 'integer', minimum: 1, maximum: 20, description: 'Child depth (default 5)' },
          properties: { type: 'boolean', description: 'Include property values of the children too (the block itself always shows them)' },
          include_ids: IDS_ARG,
        },
        required: ['uuid'],
        additionalProperties: false,
      },
      label: () => 'reading a block',
      run: withGraph(async (argumentsRecord, toolContext) => {
        const uuid = argString(argumentsRecord, 'uuid', { required: true, max: 64 }) as string;
        if (!isUuid(uuid)) throw new ToolInputError('"uuid" must be a block uuid');
        const depth = argInt(argumentsRecord, 'depth', { min: 1, max: 20, fallback: 5 });
        const collector = new GraphReadCollector(deps.policy, toolContext.locality);
        const node = (await deps.reader.byUuids([uuid]))[0];
        const notFoundBlock = { text: `No block with id ${uuid}.`, sentUuids: [], hiddenCount: 0 };
        if (!node || node.createdFromProperty !== null) return notFoundBlock;
        const includeIds = idsFor(argumentsRecord);
        if (isPage(node)) return getPage({ title: node.title, depth, properties: argBool(argumentsRecord, 'properties', false), include_ids: includeIds }, toolContext);
        const parentChain = chainOf(node);
        if (!collector.visible(node, parentChain)) return notFoundBlock;
        const page = parentChain.at(-1) as GNode;
        collector.use(node);
        const tree = buildTree(page, await deps.reader.pageBlocks(page.id));
        const childItems = visibleOutline(tree, node.id, [node, ...parentChain], collector, depth);
        const blockLines = [...(await renderOutline(deps, collector, [{ node, depth: 0 }], 'values', '', includeIds)), ...timestampLines(node, '')];
        const body = await renderOutline(deps, collector, childItems, viewFor(argumentsRecord), '  ', includeIds);
        return withImages(collector.output([`On page "${page.title}"`, ...blockLines, ...body].join('\n')), [node, ...childItems.map((item) => item.node)], toolContext);
      }),
    },
    {
      name: 'get_backlinks',
      kind: 'read',
      description: 'List blocks that reference a page (linked references). Results include block IDs by default for direct follow-up reads.',
      inputSchema: {
        type: 'object',
        properties: { title: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50 }, properties: PROPERTIES_ARG, include_ids: IDS_ARG },
        required: ['title'],
        additionalProperties: false,
      },
      label: (argumentsRecord) => `finding links to "${clipText(String(argumentsRecord.title ?? ''), 40)}"`,
      run: withGraph(async (argumentsRecord, toolContext) => {
        const title = argString(argumentsRecord, 'title', { required: true, max: 300 }) as string;
        const limit = argInt(argumentsRecord, 'limit', { min: 1, max: 50, fallback: 20 });
        const collector = new GraphReadCollector(deps.policy, toolContext.locality);
        const page = await deps.reader.pageByTitle(title);
        if (!page || !collector.visible(page, [])) return notFoundPage(title);
        const lines = await renderHits(deps, collector, await deps.reader.backlinks(page.id, 200), limit, viewFor(argumentsRecord), idsFor(argumentsRecord, true));
        return collector.output(lines.length ? lines.join('\n') : `No blocks link to "${page.title}".`);
      }),
    },
    {
      name: 'list_tasks',
      kind: 'read',
      description: 'List tasks, optionally by status (e.g. todo, doing, done).',
      inputSchema: {
        type: 'object',
        properties: {
          status: { type: 'string', description: 'todo, doing, done, ...' },
          limit: { type: 'integer', minimum: 1, maximum: 50 },
          properties: PROPERTIES_ARG,
          include_ids: IDS_ARG,
        },
        additionalProperties: false,
      },
      label: (argumentsRecord) => (argumentsRecord.status ? `listing ${clipText(String(argumentsRecord.status), 20)} tasks` : 'listing tasks'),
      run: withGraph(async (argumentsRecord, toolContext) => {
        const status = argString(argumentsRecord, 'status', { required: false, max: 40 });
        if (status !== undefined && !/^[A-Za-z-]+$/.test(status)) throw new ToolInputError('"status" must be a word like todo');
        const limit = argInt(argumentsRecord, 'limit', { min: 1, max: 50, fallback: 20 });
        const collector = new GraphReadCollector(deps.policy, toolContext.locality);
        const taskIds = await deps.reader.listTasks({ limit: 200, ...(status !== undefined ? { status: status.toLowerCase() } : {}) });
        const lines = await renderHits(deps, collector, await deps.reader.byIds(taskIds), limit, viewFor(argumentsRecord), idsFor(argumentsRecord));
        return collector.output(lines.length ? lines.join('\n') : 'No tasks.');
      }),
    },
    {
      name: 'list_pages',
      kind: 'read',
      description: 'List recently updated pages, or only journal pages.',
      inputSchema: {
        type: 'object',
        properties: { journal_only: { type: 'boolean' }, limit: { type: 'integer', minimum: 1, maximum: 100 }, properties: PROPERTIES_ARG },
        additionalProperties: false,
      },
      label: (argumentsRecord) => (argumentsRecord.journal_only ? 'listing journals' : 'listing pages'),
      run: withGraph(async (argumentsRecord, toolContext) => {
        const journalOnly = argBool(argumentsRecord, 'journal_only', false);
        const limit = argInt(argumentsRecord, 'limit', { min: 1, max: 100, fallback: 30 });
        const collector = new GraphReadCollector(deps.policy, toolContext.locality);
        const nodes = (await deps.reader.byIds(await deps.reader.listPages({ journalOnly, limit: Math.min(200, limit * 3) }))).filter(isPage);
        const lines = await renderHits(deps, collector, nodes, limit, viewFor(argumentsRecord), false);
        return collector.output(lines.length ? lines.join('\n') : 'No pages.');
      }),
    },
    {
      name: 'list_tags',
      kind: 'read',
      description: 'List tag names and their visible schemas. Results remain filtered by the privacy rules.',
      inputSchema: {
        type: 'object',
        properties: { limit: { type: 'integer', minimum: 1, maximum: 100 } },
        additionalProperties: false,
      },
      label: () => 'listing tags',
      run: withGraph(async (argumentsRecord, toolContext) => {
        const limit = argInt(argumentsRecord, 'limit', { min: 1, max: 100, fallback: 50 });
        const collector = new GraphReadCollector(deps.policy, toolContext.locality);
        const nodes = await deps.reader.byIds(await deps.reader.listTags({ limit: Math.min(200, limit * 3) }));
        const lines = await renderDiscovery(deps, collector, nodes.filter((node) => discoveryKind(node) === 'tag'), limit, false);
        return collector.output(lines.length ? lines.join('\n') : 'No visible tags.');
      }),
    },
    {
      name: 'search_tags',
      kind: 'read',
      description: 'Search tag names by word. Results remain filtered by the privacy rules.',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50 } },
        required: ['query'],
        additionalProperties: false,
      },
      label: (argumentsRecord) => `searching tags "${clipText(String(argumentsRecord.query ?? ''), 40)}"`,
      run: withGraph(async (argumentsRecord, toolContext) => {
        const query = argString(argumentsRecord, 'query', { required: true, max: 300 }) as string;
        const limit = argInt(argumentsRecord, 'limit', { min: 1, max: 50, fallback: 20 });
        const collector = new GraphReadCollector(deps.policy, toolContext.locality);
        const nodes = await deps.reader.byIds((await deps.reader.searchTags(query)).slice(0, 200));
        const lines = await renderDiscovery(deps, collector, nodes.filter((node) => discoveryKind(node) === 'tag'), limit, false);
        return collector.output(lines.length ? lines.join('\n') : 'No matching visible tags.');
      }),
    },
    {
      name: 'search_properties',
      kind: 'read',
      description: 'Search property names, types and choices without exposing hidden property values.',
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 100 } },
        required: ['query'],
        additionalProperties: false,
      },
      label: (argumentsRecord) => `searching properties "${clipText(String(argumentsRecord.query ?? ''), 40)}"`,
      run: withGraph(async (argumentsRecord, toolContext) => {
        const query = argString(argumentsRecord, 'query', { required: true, max: 300 }) as string;
        const limit = argInt(argumentsRecord, 'limit', { min: 1, max: 100, fallback: 30 });
        const collector = new GraphReadCollector(deps.policy, toolContext.locality);
        const matching = [...(await deps.reader.properties()).values()]
          .filter((property) => property.title.toLocaleLowerCase().includes(query.toLocaleLowerCase()) && property.title.toLowerCase() !== ACCESS_PROPERTY)
          .slice(0, limit * 3);
        const pages = new Map((await deps.reader.byIds(matching.filter((property) => !property.builtIn).map((property) => property.id))).map((node) => [node.id, node]));
        const lines: string[] = [];
        for (const property of matching) {
          if (!property.builtIn) {
            const node = pages.get(property.id);
            if (!node || !collector.visible(node, [])) {
              collector.hidden += 1;
              continue;
            }
            collector.use(node);
          }
          if (lines.length >= limit) break;
          lines.push(`- property ${property.title} — ${typeLabel(property)}${deps.policy.isProtectedProperty(property.title) ? ' (privacy controlled)' : ''}`);
        }
        return collector.output(lines.length ? lines.join('\n') : 'No matching visible properties.');
      }),
    },
    {
      name: 'list_nodes',
      kind: 'read',
      description: 'List recently changed pages, blocks, tags and property nodes, optionally filtered by tag or property. This stays privacy-filtered; use normal reads for content.',
      inputSchema: {
        type: 'object',
        properties: {
          tags: { type: 'array', items: { type: 'string' }, description: 'Up to 10 tags, without # (all must match)' },
          properties: { type: 'array', items: { type: 'string' }, description: 'Up to 10 property names (all must exist)' },
          limit: { type: 'integer', minimum: 1, maximum: 100 },
          include_ids: IDS_ARG,
        },
        additionalProperties: false,
      },
      label: () => 'listing graph nodes',
      run: withGraph(async (argumentsRecord, toolContext) => {
        const limit = argInt(argumentsRecord, 'limit', { min: 1, max: 100, fallback: 30 });
        const tags = filterNames(argumentsRecord.tags, 'tags');
        const properties = filterNames(argumentsRecord.properties, 'properties');
        const collector = new GraphReadCollector(deps.policy, toolContext.locality);
        const nodes = await deps.reader.byIds(await deps.reader.listNodes({ limit: Math.min(200, limit * 3), ...(tags ? { tags } : {}), ...(properties ? { properties } : {}) }));
        // `list_nodes` can include property entities. Keep the access-control property out just
        // like list/search_properties, rather than letting this broad discovery route reveal it.
        const ordinaryNodes = nodes.filter((node) => discoveryKind(node) !== 'property' || node.title.toLowerCase() !== ACCESS_PROPERTY);
        const lines = await renderDiscovery(deps, collector, ordinaryNodes, limit, idsFor(argumentsRecord));
        return collector.output(lines.length ? lines.join('\n') : 'No visible nodes.');
      }),
    },
    {
      name: 'list_properties',
      kind: 'read',
      description:
        'List the properties in this graph: name, value type or allowed choices, and whether you can set it (with update_blocks set_properties). ' +
        'Use before setting a property you have not seen yet.',
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      label: () => 'listing properties',
      run: withGraph(async (_unusedArguments, toolContext) => {
        const collector = new GraphReadCollector(deps.policy, toolContext.locality);
        const propertyInfos = [...(await deps.reader.properties()).values()].filter((property) => property.title.toLowerCase() !== ACCESS_PROPERTY);
        // A property is also a page: rules that hide that page hide the property too.
        const propertyPagesById = new Map((await deps.reader.byIds(propertyInfos.filter((property) => !property.builtIn).map((property) => property.id))).map((node) => [node.id, node]));
        const userPropertyLines: string[] = [];
        const builtInPropertyLines: string[] = [];
        for (const property of propertyInfos.sort((firstProperty, secondProperty) => firstProperty.title.localeCompare(secondProperty.title))) {
          const isPrivacyProtected = deps.policy.isProtectedProperty(property.title);
          const settable = canSet(property) && !isPrivacyProtected;
          if (property.builtIn) {
            // Only the built-ins that matter on ordinary blocks: the settable ones and alias.
            if (settable || property.ident === 'block/alias') builtInPropertyLines.push(`- ${property.title} — ${typeLabel(property)}${settable ? '' : ' (read-only)'}`);
            continue;
          }
          const propertyPage = propertyPagesById.get(property.id);
          if (!propertyPage || !collector.visible(propertyPage, [])) {
            collector.hidden += 1;
            continue;
          }
          const note = isPrivacyProtected ? ' (privacy setting: only the user changes it)' : settable ? '' : ' (read-only)';
          userPropertyLines.push(`- ${property.title} — ${typeLabel(property)}${note}`);
        }
        const lines = [
          'Your properties:',
          ...(userPropertyLines.length ? userPropertyLines : ['(none)']),
          'Built-in:',
          ...(builtInPropertyLines.length ? builtInPropertyLines : ['(none)']),
        ];
        return collector.output(lines.join('\n'));
      }),
    },
    {
      name: 'find_by_property',
      kind: 'read',
      description:
        'Find blocks and pages that have a property, optionally with a value (case-insensitive, matches part of the value) ' +
        'or a range (from/to: dates like 2026-11-01, or numbers). Returns them with all their property values. ' +
        'E.g. {"name":"priority","value":"high"} or {"name":"deadline","from":"2026-11-01","to":"2026-11-07"}.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Property name, e.g. "priority"' },
          value: { type: 'string', description: 'Text the value should contain' },
          from: { type: 'string', description: 'Lowest value (date YYYY-MM-DD, or a number)' },
          to: { type: 'string', description: 'Highest value (date YYYY-MM-DD, or a number); a date includes that whole day' },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Max results (default 20)' },
          include_ids: IDS_ARG,
        },
        required: ['name'],
        additionalProperties: false,
      },
      label: (argumentsRecord) => `finding "${clipText(String(argumentsRecord.name ?? ''), 30)}"${argumentsRecord.value ? ` = "${clipText(String(argumentsRecord.value), 30)}"` : ''}`,
      run: withGraph(async (argumentsRecord, toolContext) => {
        const name = argString(argumentsRecord, 'name', { required: true, max: 200 }) as string;
        const matchingValue = argString(argumentsRecord, 'value', { required: false, max: 300 })?.trim().toLowerCase().replace(/^\[\[(.*)\]\]$/, '$1');
        const rangeStart = argString(argumentsRecord, 'from', { required: false, max: 40 })?.trim();
        const rangeEnd = argString(argumentsRecord, 'to', { required: false, max: 40 })?.trim();
        const limit = argInt(argumentsRecord, 'limit', { min: 1, max: 50, fallback: 20 });
        const collector = new GraphReadCollector(deps.policy, toolContext.locality);
        const propertyInfoByIdent = await deps.reader.properties();
        const propertyInfo = resolveProperty(propertyInfoByIdent, name);
        if (!propertyInfo || propertyInfo.title.toLowerCase() === ACCESS_PROPERTY) return collector.output(`No property named "${name}". (list_properties shows them all.)`);
        const isNumeric = propertyInfo.type === 'number';
        if (isNumeric && [rangeStart, rangeEnd].some((boundary) => boundary !== undefined && !Number.isFinite(Number(boundary)))) throw new ToolInputError('"from"/"to" must be numbers for this property');
        const nodes = await deps.reader.byIds(await deps.reader.withProperty(propertyInfo.ident, 500));
        // Filter only after the privacy check, on what the model may see, so a value can't be probed for.
        const visibleItems = visibleGraphItems(collector, nodes, 500, false);
        const hiddenRefs = await hiddenRefTargets(deps, collector, visibleItems.map((item) => item.node));
        const matchingItems = visibleItems.filter(({ node }) => {
          const entry = node.properties.find((property) => property.info.ident === propertyInfo.ident);
          if (!entry) return false;
          return entry.values.some((propertyValue) => {
            const displayedValue = valueText(propertyValue, hiddenRefs);
            if (displayedValue === HIDDEN_MARK) return false;
            const comparableValue = propertyValue.target ? propertyValue.text : displayedValue;
            if (matchingValue !== undefined && matchingValue !== '' && !comparableValue.toLowerCase().includes(matchingValue)) return false;
            return inRange(comparableValue, isNumeric, rangeStart, rangeEnd);
          });
        });
        const shownItems = matchingItems.slice(0, limit);
        for (const item of shownItems) collector.use(item.node);
        const lines = renderGraphHitLines(shownItems, hiddenRefs, 'values', idsFor(argumentsRecord));
        if (matchingItems.length > limit) lines.push(`(${matchingItems.length - limit} more; raise "limit" or narrow the value)`);
        return collector.output(lines.length ? lines.join('\n') : `Nothing visible has ${propertyInfo.title}${matchingValue ? ` containing "${matchingValue}"` : ''}${rangeStart || rangeEnd ? ' in that range' : ''}.`);
      }),
    },
  ];
}
