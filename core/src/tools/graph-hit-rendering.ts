import { chainOf, isPage } from '../graph/graph-entities.ts';
import type { GNode, Ref } from '../graph/graph-entities.ts';
import { WHITESPACE_RUN } from '../shared/text-patterns.ts';
import {
  clipText,
  hiddenRefTargets,
  nodeIdTag,
  propertyLines,
  propertyNote,
  renderReferenceText,
  shownProperties,
  statusNote,
  tagSuffix,
  textOf,
} from './graph-read-rendering.ts';
import type { GraphReadCollector, GraphReadSession, RenderOptions } from './graph-read-rendering.ts';

/** Result lines for search, list and discovery tools. Outlines live in `graph-read-rendering.ts`. */

const MAX_BREADCRUMB_PART_CHARS = 160;
const MAX_DISCOVERY_PROPERTIES_CHARS = 200;
const MAX_SEARCH_CHILD_CONTEXT_CHARS = 2_000;
const MAX_SEARCH_CHILD_CHARS = 800;
const MORE_CHILDREN_LINE = '  ↳ (more direct children; use get_block with this result id to read them)';

export type GraphHit = { node: GNode; page: GNode | undefined };
export type HitOptions = RenderOptions & { limit: number };

/** Keeps visible nodes up to limit, counting all hidden nodes and marking sent ones. */
export function visibleGraphItems(
  collector: GraphReadCollector,
  nodes: readonly GNode[],
  options: { limit: number; markAsSent?: boolean },
): GraphHit[] {
  const { limit, markAsSent = true } = options;
  const visibleNodes: GraphHit[] = [];

  for (const node of nodes) {
    if (node.createdFromProperty !== null) continue;

    const chain = chainOf(node);

    if (!collector.isVisible(node, chain)) {
      collector.markHidden();
      continue;
    }

    if (visibleNodes.length >= limit) {
      collector.markResultLimit(limit);
      break;
    }

    visibleNodes.push({ node, page: isPage(node) ? undefined : chain.at(-1) });
    if (markAsSent) collector.markSent(node);
  }

  return visibleNodes;
}

function pageNote(page: GNode | undefined): string {
  return `  (page "${page?.title ?? '?'}")`;
}

export function renderGraphHitLines(
  items: readonly GraphHit[],
  hiddenRefs: Map<number, Ref>,
  { view, includeIds = true }: RenderOptions,
): string[] {
  return items.flatMap(({ node, page }) => {
    const text = isPage(node)
      ? `page "${node.title}"${tagSuffix(node, hiddenRefs)}`
      : `${textOf(node, hiddenRefs)}${statusNote(node)}${pageNote(page)}`;
    return [
      `- ${text}${propertyNote(node, view)}${nodeIdTag(node, includeIds)}`,
      ...(view === 'values' ? propertyLines(node, '', hiddenRefs) : []),
    ];
  });
}

/** One-line summary of a block with its page, for search/list results. */
export async function renderHits(
  { dependencies, collector }: GraphReadSession,
  nodes: readonly GNode[],
  options: HitOptions,
): Promise<string[]> {
  const visibleNodes = visibleGraphItems(collector, nodes, options);
  const hiddenRefs = await hiddenRefTargets(
    dependencies,
    collector,
    visibleNodes.map((item) => item.node),
  );
  return renderGraphHitLines(visibleNodes, hiddenRefs, options);
}

function visibleChildren(collector: GraphReadCollector, children: readonly GNode[]): GNode[] {
  return children.filter((child) => {
    if (child.createdFromProperty !== null) return false;

    if (!collector.isVisible(child, chainOf(child))) {
      collector.markHidden();
      return false;
    }

    collector.markSent(child);
    return true;
  });
}

/** "Page › Parent › Block", with hidden links redacted in every part. */
function breadcrumbPath(node: GNode, hiddenRefs: Map<number, Ref>): string {
  const chain = chainOf(node);
  const page = chain.at(-1);
  const ancestors = chain.slice(0, -1).reverse();
  return [page, ...ancestors, node]
    .filter((item): item is GNode => item !== undefined)
    .map((item) =>
      clipText(
        renderReferenceText(item.title, item.refs, hiddenRefs).replace(WHITESPACE_RUN, ' ').trim(),
        MAX_BREADCRUMB_PART_CHARS,
      ),
    )
    .filter(Boolean)
    .join(' › ');
}

function childLines(
  children: readonly GNode[],
  hiddenRefs: Map<number, Ref>,
  { view, includeIds = true }: RenderOptions,
): string[] {
  const lines: string[] = [];
  let childCharacters = 0;

  for (const child of children) {
    const childText = clipText(textOf(child, hiddenRefs), MAX_SEARCH_CHILD_CHARS);

    if (childCharacters > 0 && childCharacters + childText.length > MAX_SEARCH_CHILD_CONTEXT_CHARS) {
      return [...lines, MORE_CHILDREN_LINE];
    }

    childCharacters += childText.length;
    lines.push(
      `  ↳ ${childText}${statusNote(child)}${propertyNote(child, view)}${nodeIdTag(child, includeIds)}`,
      ...(view === 'values' ? propertyLines(child, '  ', hiddenRefs) : []),
    );
  }

  return lines;
}

/**
 * Search is usually the first stop, so make a question heading usable without a second full-page
 * read: show its breadcrumb and direct visible children (often the answer). The child text is
 * bounded only to protect a tool result; `get_block` remains available for a deeper outline.
 */
export async function renderSearchHitsWithChildren(
  { dependencies, collector }: GraphReadSession,
  matches: { nodes: readonly GNode[]; childrenByParentId: ReadonlyMap<number, readonly GNode[]> },
  options: HitOptions,
): Promise<string[]> {
  const { view, includeIds = true } = options;
  const hitsWithChildren = visibleGraphItems(collector, matches.nodes, options).map(({ node }) => ({
    node,
    children: visibleChildren(collector, matches.childrenByParentId.get(node.id) ?? []),
  }));
  const hiddenRefs = await hiddenRefTargets(dependencies, collector, [
    ...hitsWithChildren.flatMap(({ node }) => [node, ...chainOf(node)]),
    ...hitsWithChildren.flatMap(({ children }) => children),
  ]);
  return hitsWithChildren.flatMap(({ node, children }) => {
    const text = breadcrumbPath(node, hiddenRefs) || textOf(node, hiddenRefs);
    return [
      `- ${text}${statusNote(node)}${propertyNote(node, view)}${nodeIdTag(node, includeIds)}`,
      ...(view === 'values' ? propertyLines(node, '', hiddenRefs) : []),
      ...childLines(children, hiddenRefs, options),
    ];
  });
}

/** Tags and property schemas are entities too, but calling either one a page is confusing. */
export function discoveryKind(node: GNode): 'tag' | 'property' | 'page' | 'block' | 'node' {
  if (node.ident?.includes('.class/')) return 'tag';
  if (node.ident?.includes('.property/')) return 'property';
  if (isPage(node)) return 'page';
  if (node.pageId !== null) return 'block';

  return 'node';
}

function discoveryPropertyNote(node: GNode): string {
  const properties = shownProperties(node)
    .map((property) => property.info.title)
    .join(', ');
  return properties ? `  (props: ${clipText(properties, MAX_DISCOVERY_PROPERTIES_CHARS)})` : '';
}

function discoveryText({ node, page }: GraphHit, hiddenRefs: Map<number, Ref>): string {
  const properties = discoveryPropertyNote(node);

  switch (discoveryKind(node)) {
    case 'tag':
      return `tag #${node.title}${tagSuffix(node, hiddenRefs)}${properties}`;
    case 'property':
      return `property ${node.title}${properties}`;
    case 'page':
      return `page "${node.title}"${tagSuffix(node, hiddenRefs)}${properties}`;
    case 'block':
      return `block ${textOf(node, hiddenRefs)}${pageNote(page)}${properties}`;
    case 'node':
      return `node ${node.title}`;
  }
}

export async function renderDiscovery(
  { dependencies, collector }: GraphReadSession,
  nodes: readonly GNode[],
  { limit, includeIds = true }: { limit: number; includeIds?: boolean },
): Promise<string[]> {
  const visibleNodes = visibleGraphItems(collector, nodes, { limit });
  const hiddenRefs = await hiddenRefTargets(
    dependencies,
    collector,
    visibleNodes.map((item) => item.node),
  );
  return visibleNodes.map((item) => `- ${discoveryText(item, hiddenRefs)}${nodeIdTag(item.node, includeIds)}`);
}
