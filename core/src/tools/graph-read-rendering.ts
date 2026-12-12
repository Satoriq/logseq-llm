import type { Locality } from '../policy/privacy-policy.ts';
import { chainOf, formatDateTime, isPage } from '../graph/graph-entities.ts';
import type { GNode, PropEntry, PropValue, Ref } from '../graph/graph-entities.ts';
import { ACCESS_PROPERTY, visibleTo } from '../policy/privacy-policy.ts';
import type { Policy } from '../policy/privacy-policy.ts';
import { HIDDEN_MARK, redactRefs } from '../policy/privacy-redaction.ts';
import { escapeRegularExpression } from '../shared/string-utils.ts';
import { ToolInputError } from './tool-contracts.ts';
import type { ToolOutput } from '../contracts/tool.ts';
import type { GraphBlockTree, PropertyView, ReadToolDeps } from './graph-read-contracts.ts';

const MAX_BLOCK_CHARS = 2000;
const MAX_OUTPUT_CHARS = 30_000;
const MAX_SEARCH_CHILD_CONTEXT_CHARS = 2_000;
const MAX_SEARCH_CHILD_CHARS = 800;

export function clipText(text: string, maximumLength: number): string {
  return text.length <= maximumLength ? text : `${text.slice(0, maximumLength)}…`;
}

/** Accumulates visible content and counts what privacy filtering hid. */
export class GraphReadCollector {
  readonly locality: Locality;
  readonly policy: Policy;
  sent = new Set<string>();
  hidden = 0;

  constructor(policy: Policy, locality: Locality) {
    this.policy = policy;
    this.locality = locality;
  }

  visible(node: GNode, chain: GNode[]): boolean {
    return visibleTo(this.policy.evaluate({ node, chain }).visibility, this.locality);
  }

  use(node: GNode): void {
    if (node.uuid) this.sent.add(node.uuid);
  }

  output(text: string): ToolOutput {
    const truncatedText = text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n[output truncated]` : text;
    return { text: truncatedText, sentUuids: [...this.sent], hiddenCount: this.hidden };
  }
}

/**
 * Looks up the targets of all refs, tags and property links and returns the ones the requester
 * may not see (by id). A target we can't resolve counts as hidden (fail closed).
 */
export async function hiddenRefTargets(deps: ReadToolDeps, collector: GraphReadCollector, nodes: GNode[]): Promise<Map<number, Ref>> {
  const referencesById = new Map<number, Ref>();
  for (const node of nodes) {
    for (const reference of node.refs) referencesById.set(reference.id, reference);
    for (const tag of node.tags) if (!referencesById.has(tag.id)) referencesById.set(tag.id, { id: tag.id, title: tag.title, uuid: null, isPage: true });
    for (const property of node.properties) {
      for (const propertyValue of property.values) {
        if (propertyValue.target && !referencesById.has(propertyValue.target.id)) referencesById.set(propertyValue.target.id, propertyValue.target);
        for (const reference of propertyValue.refs) if (!referencesById.has(reference.id)) referencesById.set(reference.id, reference);
      }
    }
  }
  if (referencesById.size === 0) return new Map();
  const targetNodes = await deps.reader.byIds([...referencesById.keys()]);
  const targetById = new Map(targetNodes.map((node) => [node.id, node]));
  const hiddenReferences = new Map<number, Ref>();
  for (const [referenceId, reference] of referencesById) {
    const targetNode = targetById.get(referenceId);
    if (!targetNode || !collector.visible(targetNode, chainOf(targetNode))) hiddenReferences.set(referenceId, reference);
  }
  return hiddenReferences;
}

/** User tags that text doesn't already show, so models can see and change them. */
export function tagSuffix(node: GNode, hiddenReferences: Map<number, Ref> = new Map()): string {
  const tags: string[] = [];
  for (const tag of node.tags) {
    if (!tag.title || tag.ident?.startsWith('logseq.class/') || hiddenReferences.has(tag.id)) continue;
    if (new RegExp(`#(\\[\\[)?${escapeRegularExpression(tag.title)}(?![\\w/-])`, 'i').test(node.title)) continue;
    tags.push(/\s/.test(tag.title) ? `#[[${tag.title}]]` : `#${tag.title}`);
  }
  return tags.length ? ` ${tags.join(' ')}` : '';
}

function textOf(node: GNode, hiddenReferences: Map<number, Ref>): string {
  const text = renderReferenceText(node.title, node.refs, hiddenReferences);
  return clipText(text.replace(/\r?\n/g, ' '), MAX_BLOCK_CHARS) + tagSuffix(node, hiddenReferences);
}

/** Properties the model can see: not the privacy setting or task status. */
function shownProperties(node: GNode): PropEntry[] {
  return node.properties.filter((property) => property.info.title.toLowerCase() !== ACCESS_PROPERTY && property.info.ident !== 'logseq.property/status');
}

/** A readable page/block link; blocks retain an exact tool handle for `get_block`. */
function blockReferenceText(reference: Ref): string | null {
  if (!reference.uuid) return null;
  const title = clipText(reference.title.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim(), 300);
  if (title === '') return null;
  // Keep the display unambiguous even if a user put wiki-link delimiters in the target text.
  const linkTitle = title.replaceAll('[[', '［［').replaceAll(']]', '］］');
  return reference.isPage ? `[[${linkTitle}]]` : `[[${linkTitle}]] (id:${reference.uuid})`;
}

/**
 * Redacts hidden targets and replaces raw UUID links with their page/block titles. A raw
 * `((uuid))` or `[[uuid]]` is difficult for a model to reason about; block labels retain a
 * small id suffix for a later get_block or exact edit.
 */
export function renderReferenceText(text: string, references: readonly Ref[], hiddenReferences: Map<number, Ref>): string {
  const hidden = references.filter((reference) => hiddenReferences.has(reference.id));
  const redacted = redactRefs(text, hidden).text;
  const labels = new Map<string, string>();
  for (const reference of references) {
    if (hiddenReferences.has(reference.id) || !reference.uuid) continue;
    const label = blockReferenceText(reference);
    if (label) labels.set(reference.uuid.toLowerCase(), label);
  }
  if (labels.size === 0) return redacted;
  const blockLink = /(?:\(\(([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)\)|\[\[([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\]\])/gi;
  return redacted.replace(blockLink, (matchedLink, parenUuid: string | undefined, wikiUuid: string | undefined) => labels.get((parenUuid ?? wikiUuid ?? '').toLowerCase()) ?? matchedLink);
}

/** One value as the model sees it: [[Page]], a labeled block link, or text with hidden links redacted. */
export function valueText(propertyValue: PropValue, hiddenReferences: Map<number, Ref>): string {
  if (propertyValue.target) {
    if (hiddenReferences.has(propertyValue.target.id)) return HIDDEN_MARK;
    if (!propertyValue.target.isPage) return blockReferenceText(propertyValue.target) ?? propertyValue.text;
    const rendered = blockReferenceText(propertyValue.target);
    const rawUuidLink = propertyValue.target.uuid !== null && new RegExp(`^\\[\\[${escapeRegularExpression(propertyValue.target.uuid)}\\]\\]$`, 'i').test(propertyValue.text);
    return (propertyValue.text === propertyValue.target.title || rawUuidLink) && rendered ? rendered : propertyValue.text;
  }
  return renderReferenceText(propertyValue.text, propertyValue.refs, hiddenReferences).replace(/\r?\n/g, ' ');
}

export function propertyLines(node: GNode, indent: string, hiddenReferences: Map<number, Ref>): string[] {
  return shownProperties(node).map((property) => `${indent}  ${property.info.title}:: ${clipText(property.values.map((propertyValue) => valueText(propertyValue, hiddenReferences)).join(', '), 300)}`);
}

function propertyNote(node: GNode, view: PropertyView): string {
  if (view !== 'names') return '';
  const names = shownProperties(node).map((property) => property.info.title);
  return names.length ? `  (props: ${clipText(names.join(', '), 200)})` : '';
}

export function timestampLines(node: GNode, indent: string): string[] {
  const timestamps: string[] = [];
  if (node.createdAt !== null) timestamps.push(`created ${formatDateTime(node.createdAt)}`);
  if (node.updatedAt !== null && node.updatedAt !== node.createdAt) timestamps.push(`updated ${formatDateTime(node.updatedAt)}`);
  return timestamps.length ? [`${indent}  (${timestamps.join(', ')})`] : [];
}

export function nodeIdTag(node: GNode, includeIds = true): string {
  return includeIds && node.uuid ? `  [id:${node.uuid}]` : '';
}

export function buildTree(page: GNode, blocks: GNode[]): GraphBlockTree {
  const children = new Map<number, GNode[]>();
  for (const block of blocks) {
    if (block.createdFromProperty !== null || block.parentId === null) continue;
    const childBlocks = children.get(block.parentId) ?? [];
    childBlocks.push(block);
    children.set(block.parentId, childBlocks);
  }
  for (const childBlocks of children.values()) childBlocks.sort((firstBlock, secondBlock) => (firstBlock.order < secondBlock.order ? -1 : firstBlock.order > secondBlock.order ? 1 : firstBlock.id - secondBlock.id));
  return { page, children };
}

function subtreeSize(tree: GraphBlockTree, id: number): number {
  let descendantCount = 0;
  for (const child of tree.children.get(id) ?? []) descendantCount += 1 + subtreeSize(tree, child.id);
  return descendantCount;
}

/** Walks a tree under rootId, keeping only visible blocks. */
export function visibleOutline(tree: GraphBlockTree, rootId: number, rootChain: GNode[], collector: GraphReadCollector, maxDepth: number): { node: GNode; depth: number }[] {
  const visibleItems: { node: GNode; depth: number }[] = [];
  const walk = (parentId: number, chain: GNode[], depth: number): void => {
    for (const child of tree.children.get(parentId) ?? []) {
      if (!collector.visible(child, chain)) {
        collector.hidden += 1 + subtreeSize(tree, child.id);
        continue;
      }
      visibleItems.push({ node: child, depth });
      collector.use(child);
      if (depth + 1 < maxDepth) walk(child.id, [child, ...chain], depth + 1);
    }
  };
  walk(rootId, rootChain, 0);
  return visibleItems;
}

export async function renderOutline(
  deps: ReadToolDeps,
  collector: GraphReadCollector,
  items: { node: GNode; depth: number }[],
  view: PropertyView,
  baseIndent = '',
  includeIds = true,
): Promise<string[]> {
  const hiddenRefs = await hiddenRefTargets(deps, collector, items.map((item) => item.node));
  const lines: string[] = [];
  for (const { node, depth } of items) {
    const indent = baseIndent + '  '.repeat(depth);
    lines.push(`${indent}- ${textOf(node, hiddenRefs)}${node.status ? `  (status: ${node.status})` : ''}${propertyNote(node, view)}${nodeIdTag(node, includeIds)}`);
    if (view === 'values') lines.push(...propertyLines(node, indent, hiddenRefs));
  }
  return lines;
}

export function notFoundPage(title: string): ToolOutput {
  return { text: `No page named "${title}".`, sentUuids: [], hiddenCount: 0 };
}

/** Keeps visible nodes up to limit, counting all hidden nodes and marking sent ones. */
export function visibleGraphItems(collector: GraphReadCollector, nodes: GNode[], limit: number, markAsSent = true): { node: GNode; page: GNode | undefined }[] {
  const visibleNodes: { node: GNode; page: GNode | undefined }[] = [];
  for (const node of nodes) {
    if (node.createdFromProperty !== null) continue;
    const chain = chainOf(node);
    if (!collector.visible(node, chain)) {
      collector.hidden += 1;
      continue;
    }
    if (visibleNodes.length >= limit) break;
    visibleNodes.push({ node, page: isPage(node) ? undefined : chain.at(-1) });
    if (markAsSent) collector.use(node);
  }
  return visibleNodes;
}

export function renderGraphHitLines(items: { node: GNode; page: GNode | undefined }[], hiddenRefs: Map<number, Ref>, view: PropertyView, includeIds = true): string[] {
  const lines: string[] = [];
  for (const { node, page } of items) {
    lines.push(
      isPage(node)
        ? `- page "${node.title}"${tagSuffix(node, hiddenRefs)}${propertyNote(node, view)}${nodeIdTag(node, includeIds)}`
        : `- ${textOf(node, hiddenRefs)}${node.status ? `  (status: ${node.status})` : ''}  (page "${page?.title ?? '?'}")${propertyNote(node, view)}${nodeIdTag(node, includeIds)}`,
    );
    if (view === 'values') lines.push(...propertyLines(node, '', hiddenRefs));
  }
  return lines;
}

/** One-line summary of a block with its page, for search/list results. */
export async function renderHits(deps: ReadToolDeps, collector: GraphReadCollector, nodes: GNode[], limit: number, view: PropertyView, includeIds = true): Promise<string[]> {
  const visibleNodes = visibleGraphItems(collector, nodes, limit);
  const hiddenRefs = await hiddenRefTargets(deps, collector, visibleNodes.map((item) => item.node));
  return renderGraphHitLines(visibleNodes, hiddenRefs, view, includeIds);
}

/**
 * Search is usually the first stop, so make a question heading usable without a second full-page
 * read: show its breadcrumb and direct visible children (often the answer). The child text is
 * bounded only to protect a tool result; `get_block` remains available for a deeper outline.
 */
export async function renderSearchHitsWithChildren(
  deps: ReadToolDeps,
  collector: GraphReadCollector,
  nodes: GNode[],
  limit: number,
  view: PropertyView,
  includeIds: boolean,
  childrenByParentId: ReadonlyMap<number, readonly GNode[]>,
): Promise<string[]> {
  const visibleNodes = visibleGraphItems(collector, nodes, limit);
  const childrenByParent = new Map<number, GNode[]>();
  for (const { node } of visibleNodes) {
    const visibleChildren: GNode[] = [];
    for (const child of childrenByParentId.get(node.id) ?? []) {
      if (child.createdFromProperty !== null) continue;
      if (!collector.visible(child, chainOf(child))) {
        collector.hidden += 1;
        continue;
      }
      collector.use(child);
      visibleChildren.push(child);
    }
    if (visibleChildren.length > 0) childrenByParent.set(node.id, visibleChildren);
  }
  const referenceNodes = [
    ...visibleNodes.flatMap(({ node }) => [node, ...chainOf(node)]),
    ...[...childrenByParent.values()].flat(),
  ];
  const hiddenRefs = await hiddenRefTargets(deps, collector, referenceNodes);
  const path = (node: GNode): string => {
    const chain = chainOf(node);
    const page = chain.at(-1);
    const ancestors = chain.slice(0, -1).reverse();
    return [page, ...ancestors, node]
      .filter((item): item is GNode => item !== undefined)
      .map((item) => clipText(renderReferenceText(item.title, item.refs, hiddenRefs).replace(/\s+/g, ' ').trim(), 160))
      .filter(Boolean)
      .join(' › ');
  };
  const lines: string[] = [];
  for (const { node } of visibleNodes) {
    const parentPath = path(node);
    lines.push(`- ${parentPath || textOf(node, hiddenRefs)}${node.status ? `  (status: ${node.status})` : ''}${propertyNote(node, view)}${nodeIdTag(node, includeIds)}`);
    if (view === 'values') lines.push(...propertyLines(node, '', hiddenRefs));
    let childCharacters = 0;
    let omittedChildren = false;
    for (const child of childrenByParent.get(node.id) ?? []) {
      const childText = clipText(textOf(child, hiddenRefs), MAX_SEARCH_CHILD_CHARS);
      if (childCharacters > 0 && childCharacters + childText.length > MAX_SEARCH_CHILD_CONTEXT_CHARS) {
        omittedChildren = true;
        break;
      }
      childCharacters += childText.length;
      lines.push(`  ↳ ${childText}${child.status ? `  (status: ${child.status})` : ''}${propertyNote(child, view)}${nodeIdTag(child, includeIds)}`);
      if (view === 'values') lines.push(...propertyLines(child, '  ', hiddenRefs));
    }
    if (omittedChildren) lines.push('  ↳ (more direct children; use get_block with this result id to read them)');
  }
  return lines;
}

/** Tags and property schemas are entities too, but calling either one a page is confusing. */
export function discoveryKind(node: GNode): 'tag' | 'property' | 'page' | 'block' | 'node' {
  if (node.ident?.includes('.class/')) return 'tag';
  if (node.ident?.includes('.property/')) return 'property';
  if (isPage(node)) return 'page';
  if (node.pageId !== null) return 'block';
  return 'node';
}

export async function renderDiscovery(deps: ReadToolDeps, collector: GraphReadCollector, nodes: GNode[], limit: number, includeIds = true): Promise<string[]> {
  const visibleNodes = visibleGraphItems(collector, nodes, limit);
  const hiddenRefs = await hiddenRefTargets(deps, collector, visibleNodes.map((item) => item.node));
  return visibleNodes.map(({ node, page }) => {
    const kind = discoveryKind(node);
    const properties = shownProperties(node).map((property) => property.info.title).join(', ');
    const suffix = properties ? `  (props: ${clipText(properties, 200)})` : '';
    if (kind === 'tag') return `- tag #${node.title}${tagSuffix(node, hiddenRefs)}${suffix}${nodeIdTag(node, includeIds)}`;
    if (kind === 'property') return `- property ${node.title}${suffix}${nodeIdTag(node, includeIds)}`;
    if (kind === 'page') return `- page "${node.title}"${tagSuffix(node, hiddenRefs)}${suffix}${nodeIdTag(node, includeIds)}`;
    if (kind === 'block') return `- block ${textOf(node, hiddenRefs)}  (page "${page?.title ?? '?'}")${suffix}${nodeIdTag(node, includeIds)}`;
    return `- node ${node.title}${nodeIdTag(node, includeIds)}`;
  });
}

export function filterNames(raw: unknown, key: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 10) throw new ToolInputError(`"${key}" must be a list of 1 to 10 names`);
  const names = raw.map((value) => {
    if (typeof value !== 'string') throw new ToolInputError(`every "${key}" entry must be text`);
    const name = value.trim().replace(/^#/, '');
    if (name === '' || name.length > 100 || /[\0\r\n,]/.test(name)) throw new ToolInputError(`invalid name in "${key}"`);
    return name;
  });
  return names.join(',');
}

/** "2026-11" matches "2026-11-05 14:00"; numbers compare as numbers. */
export function inRange(text: string, numeric: boolean, from: string | undefined, to: string | undefined): boolean {
  if (numeric) {
    const numericValue = Number(text);
    if (!Number.isFinite(numericValue)) return false;
    if (from !== undefined && numericValue < Number(from)) return false;
    if (to !== undefined && numericValue > Number(to)) return false;
    return true;
  }
  if (from !== undefined && text.slice(0, from.length) < from) return false;
  if (to !== undefined && text.slice(0, to.length) > to) return false;
  return true;
}
