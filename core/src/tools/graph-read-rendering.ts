import { UUID_PATTERN } from '../shared/guards.ts';
import { plainOutput } from './plain-output.ts';
import type { Locality } from '../policy/privacy-policy.ts';
import { chainOf, formatDateTime } from '../graph/graph-entities.ts';
import type { GNode, PropEntry, PropValue, Ref } from '../graph/graph-entities.ts';
import { ACCESS_PROPERTY, visibleTo } from '../policy/privacy-policy.ts';
import type { Policy } from '../policy/privacy-policy.ts';
import { HIDDEN_MARK, redactRefs } from '../policy/privacy-redaction.ts';
import { escapeRegularExpression } from '../shared/string-utils.ts';
import { truncate } from '../shared/text-format.ts';

import { formatTag } from './graph-write-text.ts';
import type { ToolOutput } from '../contracts/tool.ts';
import type { GraphBlockTree, PropertyView, ReadToolDeps } from './graph-read-contracts.ts';
import { LINE_BREAK, WHITESPACE_RUN } from '../shared/text-patterns.ts';
import { compareByOrder } from '../graph/block-order.ts';

const BLOCK_UUID_LINK = new RegExp(String.raw`(?:\(\((${UUID_PATTERN})\)\)|\[\[(${UUID_PATTERN})\]\])`, 'gi');

const MAX_REFERENCE_TITLE_CHARS = 300;
const MAX_PROPERTY_VALUE_CHARS = 300;
const MAX_PROPERTY_SUMMARY_CHARS = 200;

const MAX_BLOCK_CHARS = 2000;
const MAX_OUTPUT_CHARS = 30_000;

export function clipText(text: string, maximumLength: number): string {
  return truncate(text, maximumLength);
}

/** Accumulates visible content and counts what privacy filtering hid. */
export class GraphReadCollector {
  readonly locality: Locality;
  readonly policy: Policy;
  sent = new Set<string>();
  hidden = 0;
  resultLimit?: number;

  readonly budget?: number;
  constructor(policy: Policy, locality: Locality, budget?: number) {
    this.budget = budget;
    this.policy = policy;
    this.locality = locality;
  }

  isVisible(node: GNode, chain: GNode[]): boolean {
    return visibleTo(this.policy.evaluate({ node, chain }).visibility, this.locality);
  }

  markResultLimit(limit: number): void {
    this.resultLimit = limit;
  }
  markHidden(count = 1): void {
    this.hidden += count;
  }

  markSent(node: GNode): void {
    if (node.uuid) this.sent.add(node.uuid);
  }

  output(text: string): ToolOutput {
    const limit = this.budget ?? MAX_OUTPUT_CHARS;
    const truncatedText = text.length > limit ? `${text.slice(0, limit)}\n[output truncated]` : text;
    return {
      ...(this.resultLimit === undefined ? {} : { resultLimit: this.resultLimit }),
      text: truncatedText,
      sentUuids: [...this.sent],
      hiddenCount: this.hidden,
    };
  }
}

/** Everything a set of nodes points at: refs win over tags, and the first mention of a target wins after that. */
function referencesOf(nodes: readonly GNode[]): Map<number, Ref> {
  const referencesById = new Map<number, Ref>();

  const addMissing = (reference: Ref): void => {
    if (!referencesById.has(reference.id)) referencesById.set(reference.id, reference);
  };

  for (const node of nodes) {
    for (const reference of node.refs) referencesById.set(reference.id, reference);
    for (const tag of node.tags) addMissing({ id: tag.id, title: tag.title, uuid: null, isPage: true });

    for (const { target, refs } of node.properties.flatMap((property) => property.values)) {
      if (target) addMissing(target);

      refs.forEach(addMissing);
    }
  }

  return referencesById;
}

/** One read request: what it reads from, and what it has shown or hidden so far. */
export type GraphReadSession = { dependencies: ReadToolDeps; collector: GraphReadCollector };
export type RenderOptions = { view: PropertyView; includeIds?: boolean };

/**
 * Looks up the targets of all refs, tags and property links and returns the ones the requester
 * may not see (by id). A target we can't resolve counts as hidden (fail closed).
 */
export async function hiddenRefTargets(
  dependencies: ReadToolDeps,
  collector: GraphReadCollector,
  nodes: readonly GNode[],
): Promise<Map<number, Ref>> {
  const referencesById = referencesOf(nodes);
  if (referencesById.size === 0) return new Map();

  const targetNodes = await dependencies.reader.byIds([...referencesById.keys()]);
  const targetById = new Map(targetNodes.map((node) => [node.id, node]));
  return new Map(
    [...referencesById].filter(([referenceId]) => {
      const targetNode = targetById.get(referenceId);
      return !targetNode || !collector.isVisible(targetNode, chainOf(targetNode));
    }),
  );
}

/** User tags that text doesn't already show, so models can see and change them. */
export function tagSuffix(node: GNode, hiddenReferences: Map<number, Ref> = new Map()): string {
  const tags: string[] = [];

  for (const tag of node.tags) {
    if (!tag.title || tag.ident?.startsWith('logseq.class/') || hiddenReferences.has(tag.id)) continue;
    if (new RegExp(`#(\\[\\[)?${escapeRegularExpression(tag.title)}(?![\\w/-])`, 'i').test(node.title)) continue;

    tags.push(formatTag(tag.title));
  }

  return tags.length ? ` ${tags.join(' ')}` : '';
}

export function textOf(node: GNode, hiddenReferences: Map<number, Ref>, fullText = false): string {
  const text = renderReferenceText(node.title, node.refs, hiddenReferences);
  const line = text.replace(LINE_BREAK, ' ');
  return (fullText ? line : clipText(line, MAX_BLOCK_CHARS)) + tagSuffix(node, hiddenReferences);
}

/** Properties the model can see: not the privacy setting or task status. */
export function shownProperties(node: GNode): PropEntry[] {
  return node.properties.filter(
    (property) =>
      property.info.title.toLowerCase() !== ACCESS_PROPERTY && property.info.ident !== 'logseq.property/status',
  );
}

/** A readable page/block link; blocks retain an exact tool handle for `get_block`. */
function blockReferenceText(reference: Ref): string | null {
  if (!reference.uuid) return null;

  const title = clipText(
    reference.title.replace(LINE_BREAK, ' ').replace(WHITESPACE_RUN, ' ').trim(),
    MAX_REFERENCE_TITLE_CHARS,
  );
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
export function renderReferenceText(
  text: string,
  references: readonly Ref[],
  hiddenReferences: Map<number, Ref>,
): string {
  const hidden = references.filter((reference) => hiddenReferences.has(reference.id));
  const redacted = redactRefs(text, hidden).text;
  const labels = new Map<string, string>();

  for (const reference of references) {
    if (hiddenReferences.has(reference.id) || !reference.uuid) continue;

    const label = blockReferenceText(reference);
    if (label) labels.set(reference.uuid.toLowerCase(), label);
  }

  if (labels.size === 0) return redacted;

  return redacted.replace(
    BLOCK_UUID_LINK,
    (matchedLink, parenUuid: string | undefined, wikiUuid: string | undefined) =>
      labels.get((parenUuid ?? wikiUuid ?? '').toLowerCase()) ?? matchedLink,
  );
}

/** One value as the model sees it: [[Page]], a labeled block link, or text with hidden links redacted. */
export function valueText(propertyValue: PropValue, hiddenReferences: Map<number, Ref>): string {
  if (propertyValue.target) {
    if (hiddenReferences.has(propertyValue.target.id)) return HIDDEN_MARK;
    if (!propertyValue.target.isPage) return blockReferenceText(propertyValue.target) ?? propertyValue.text;

    const rendered = blockReferenceText(propertyValue.target);
    const rawUuidLink =
      propertyValue.target.uuid !== null &&
      new RegExp(`^\\[\\[${escapeRegularExpression(propertyValue.target.uuid)}\\]\\]$`, 'i').test(propertyValue.text);
    return (propertyValue.text === propertyValue.target.title || rawUuidLink) && rendered
      ? rendered
      : propertyValue.text;
  }

  return renderReferenceText(propertyValue.text, propertyValue.refs, hiddenReferences).replace(LINE_BREAK, ' ');
}

export function propertyLines(node: GNode, indent: string, hiddenReferences: Map<number, Ref>): string[] {
  return shownProperties(node).map(
    (property) =>
      `${indent}  ${property.info.title}:: ${clipText(property.values.map((propertyValue) => valueText(propertyValue, hiddenReferences)).join(', '), MAX_PROPERTY_VALUE_CHARS)}`,
  );
}

export function propertyNote(node: GNode, view: PropertyView): string {
  if (view !== 'names') return '';

  const names = shownProperties(node).map((property) => property.info.title);
  return names.length ? `  (props: ${clipText(names.join(', '), MAX_PROPERTY_SUMMARY_CHARS)})` : '';
}

export function statusNote(node: GNode): string {
  return node.status ? `  (status: ${node.status})` : '';
}

export function timestampLines(node: GNode, indent: string): string[] {
  const timestamps: string[] = [];
  if (node.createdAt !== null) timestamps.push(`created ${formatDateTime(node.createdAt)}`);

  if (node.updatedAt !== null && node.updatedAt !== node.createdAt) {
    timestamps.push(`updated ${formatDateTime(node.updatedAt)}`);
  }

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

  for (const childBlocks of children.values()) {
    childBlocks.sort(compareByOrder);
  }

  return { page, children };
}

function subtreeSize(tree: GraphBlockTree, id: number): number {
  let descendantCount = 0;
  for (const child of tree.children.get(id) ?? []) descendantCount += 1 + subtreeSize(tree, child.id);
  return descendantCount;
}

export type OutlineRoot = {
  /** The walk starts at this node's children. */
  id: number;
  /** The root itself and its parents, nearest first. */
  chain: GNode[];
  maxDepth: number;
};
export type OutlineItem = { node: GNode; depth: number };

/** Walks a tree under the root, keeping only visible blocks. */
export function visibleOutline(tree: GraphBlockTree, root: OutlineRoot, collector: GraphReadCollector): OutlineItem[] {
  const visibleItems: OutlineItem[] = [];

  const walk = (parentId: number, chain: GNode[], depth: number): void => {
    for (const child of tree.children.get(parentId) ?? []) {
      if (!collector.isVisible(child, chain)) {
        collector.markHidden(1 + subtreeSize(tree, child.id));
        continue;
      }

      visibleItems.push({ node: child, depth });
      collector.markSent(child);
      if (depth + 1 < root.maxDepth) walk(child.id, [child, ...chain], depth + 1);
    }
  };

  walk(root.id, root.chain, 0);
  return visibleItems;
}

export async function renderOutline(
  { dependencies, collector }: GraphReadSession,
  items: readonly OutlineItem[],
  {
    view,
    includeIds = true,
    indent: baseIndent = '',
    fullText = collector.budget !== undefined,
  }: RenderOptions & { indent?: string; fullText?: boolean },
): Promise<string[]> {
  const hiddenRefs = await hiddenRefTargets(
    dependencies,
    collector,
    items.map((item) => item.node),
  );
  return items.flatMap(({ node, depth }) => {
    const indent = baseIndent + '  '.repeat(depth);
    return [
      `${indent}- ${textOf(node, hiddenRefs, fullText)}${statusNote(node)}${propertyNote(node, view)}${nodeIdTag(node, includeIds)}`,
      ...(view === 'values' ? propertyLines(node, indent, hiddenRefs) : []),
    ];
  });
}

export function notFoundPage(title: string): ToolOutput {
  return plainOutput(`No page named "${title}".`);
}
