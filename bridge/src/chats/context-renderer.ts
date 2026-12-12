import { createHash } from 'node:crypto';
import { splitTextUnits } from '../policy/banned-words/index.ts';
import { chainOf, isPage } from '../graph/graph-entities/index.ts';
import type { GNode } from '../graph/graph-entities/index.ts';
import { buildTree, GraphReadCollector, hiddenRefTargets, nodeIdTag, propertyLines, renderOutline, tagSuffix, timestampLines, visibleOutline } from '../tools/graph-read-rendering.ts';
import type { PropertyView, ReadToolDeps } from '../tools/graph-read-contracts.ts';
import type { ToolOutput } from '../tools/tool-contracts/index.ts';
import type { ContextItem, Locality } from './chat-store/index.ts';

/** A deliberate "full page" still needs a bounded prompt; tools remain available for more. */
const FULL_TEXT_DEPTH = 20;
const MAX_CONTEXT_CHARS = 30_000;

/** A content-free record of exactly which requested view the model has already received. */
export type AttachedContextVersion = {
  uuid: string;
  metadata: boolean;
  text: boolean;
  /** SHA-256 values of the privacy-filtered page/block pieces; source text is never retained. */
  pieces: string[];
};

export type IncrementalAttachedContext = {
  output: ToolOutput;
  /** Versions safe to remember only after the content review allows the whole item through. */
  updates: AttachedContextVersion[];
  /** Requested views that disappeared or are now hidden, safe to forget after delivery. */
  removals: string[];
  /** Selected items omitted because this recipient already has the identical rendered view. */
  unchanged: number;
};

const UPDATE_HEADER = '[Context updates — unchanged selected pages were already provided in this chat]\n';
const UNAVAILABLE_CONTEXT = '[Previously supplied selected context is no longer available. Do not rely on its earlier contents.]';

function versionKey(item: Pick<ContextItem, 'uuid' | 'metadata' | 'text'>): string {
  return `${item.uuid.toLowerCase()}:${item.metadata ? 'm' : ''}${item.text ? 't' : ''}`;
}

type ContextPiece = { text: string; fingerprint: string };

function fingerprint(text: string): string {
  return createHash('sha256').update(text).digest('base64url');
}

/** The same line units the banned-words review sees: a block plus its property/timestamp lines. */
function contextPieces(rendered: string): ContextPiece[] {
  return splitTextUnits(rendered)
    .map((unit) => unit.lines.join('\n'))
    .filter((text) => text !== '')
    .map((text) => ({ text, fingerprint: fingerprint(text) }));
}

function versionFor(item: ContextItem, pieces: readonly ContextPiece[]): AttachedContextVersion {
  return {
    uuid: item.uuid.toLowerCase(),
    metadata: item.metadata,
    text: item.text,
    pieces: pieces.map((piece) => piece.fingerprint),
  };
}

/** Compare as a multiset, so two identical bullets still count as two separate page pieces. */
function changedPieces(pieces: readonly ContextPiece[], earlier: readonly string[]): { changed: ContextPiece[]; removed: number } {
  const remaining = new Map<string, number>();
  for (const fingerprint of earlier) remaining.set(fingerprint, (remaining.get(fingerprint) ?? 0) + 1);
  const changed: ContextPiece[] = [];
  for (const piece of pieces) {
    const count = remaining.get(piece.fingerprint) ?? 0;
    if (count === 0) changed.push(piece);
    else remaining.set(piece.fingerprint, count - 1);
  }
  return { changed, removed: [...remaining.values()].reduce((total, count) => total + count, 0) };
}

/** Keep a page title as a compact breadcrumb when only one of its blocks changed. */
function changedContextText(rendered: string, changed: readonly ContextPiece[], removed: number): string {
  const label = rendered.split('\n')[0] || 'Selected context';
  const body = changed.map((piece) => piece.text).filter((text) => text !== label);
  if (removed > 0) {
    body.push(`[${removed} previously supplied ${removed === 1 ? 'piece was' : 'pieces were'} changed or removed; use the current page if it matters.]`);
  }
  return `${label}\n[Changed parts]${body.length > 0 ? `\n${body.join('\n')}` : ''}`;
}

function fullPropertyView(dependencies: ReadToolDeps): PropertyView {
  return dependencies.propertyMode ?? 'names';
}

async function renderPage(
  dependencies: ReadToolDeps,
  collector: GraphReadCollector,
  page: GNode,
  item: ContextItem,
): Promise<string> {
  if (!collector.visible(page, [])) return '';
  collector.use(page);
  const refs = await hiddenRefTargets(dependencies, collector, [page]);
  const lines: string[] = [];
  if (item.metadata) {
    lines.push(`Page "${page.title}"${tagSuffix(page, refs)}${nodeIdTag(page, false)}`);
    lines.push(...propertyLines(page, '', refs), ...timestampLines(page, ''));
  }
  if (!item.text) return lines.join('\n');
  if (!item.metadata) lines.push(`Page text "${page.title}"${nodeIdTag(page, false)}`);
  const outline = visibleOutline(buildTree(page, await dependencies.reader.pageBlocks(page.id)), page.id, [page], collector, FULL_TEXT_DEPTH);
  const body = await renderOutline(dependencies, collector, outline, fullPropertyView(dependencies), '', false);
  lines.push(...(body.length > 0 ? body : ['(no visible blocks)']));
  return lines.join('\n');
}

async function renderBlock(
  dependencies: ReadToolDeps,
  collector: GraphReadCollector,
  block: GNode,
  item: ContextItem,
): Promise<string> {
  const parents = chainOf(block);
  if (!collector.visible(block, parents)) return '';
  const page = parents.at(-1);
  if (!page || !isPage(page)) return '';
  collector.use(block);
  const refs = await hiddenRefTargets(dependencies, collector, [block, ...parents]);
  const lines: string[] = [];
  if (item.metadata) {
    lines.push(`Block on page "${page.title}"${tagSuffix(block, refs)}${nodeIdTag(block, false)}`);
    lines.push(...propertyLines(block, '', refs), ...timestampLines(block, ''));
  }
  if (!item.text) return lines.join('\n');
  if (!item.metadata) lines.push(`Block text on page "${page.title}"${nodeIdTag(block, false)}`);
  const tree = buildTree(page, await dependencies.reader.pageBlocks(page.id));
  // The selected block always has its property values, matching get_block. Its descendants use
  // the configured normal property view, matching a page read.
  lines.push(...(await renderOutline(dependencies, collector, [{ node: block, depth: 0 }], 'values', '', false)));
  const children = visibleOutline(tree, block.id, [block, ...parents], collector, FULL_TEXT_DEPTH);
  lines.push(...(await renderOutline(dependencies, collector, children, fullPropertyView(dependencies), '  ', false)));
  return lines.join('\n');
}

/** Render one selected page/block after its UUID has crossed the untrusted panel boundary. */
async function renderItem(
  dependencies: ReadToolDeps,
  collector: GraphReadCollector,
  item: ContextItem,
): Promise<string> {
  if (!item.metadata && !item.text) return '';
  const node = (await dependencies.reader.byUuids([item.uuid]))[0];
  if (!node || node.createdFromProperty !== null) return '';
  return isPage(node)
    ? renderPage(dependencies, collector, node, item)
    : renderBlock(dependencies, collector, node, item);
}

/**
 * Renders panel-attached sources directly from the graph. The DOM only chose their UUIDs; this
 * is where locality, inherited privacy, reference redaction and the content budget are enforced.
 */
export async function renderAttachedContext(
  dependencies: ReadToolDeps,
  items: readonly ContextItem[],
  locality: Locality,
): Promise<ToolOutput> {
  await dependencies.ensureGraph();
  const collector = new GraphReadCollector(dependencies.policy, locality);
  const parts: string[] = [];
  let used = 0;
  for (const item of items.slice(0, 20)) {
    const rendered = await renderItem(dependencies, collector, item);
    if (rendered === '') continue;
    const remaining = MAX_CONTEXT_CHARS - used;
    if (remaining <= 0) {
      parts.push('[additional selected context omitted: prompt limit reached]');
      break;
    }
    if (rendered.length > remaining) {
      parts.push(`${rendered.slice(0, Math.max(0, remaining - 55))}\n[context truncated: prompt limit reached]`);
      break;
    }
    parts.push(rendered);
    used += rendered.length + 2;
  }
  return collector.output(parts.join('\n\n'));
}

/**
 * Renders only page/block views that are new or changed since this recipient last saw them.
 * The remembered state contains UUIDs, requested view flags and hashes only—never graph text.
 */
export async function renderAttachedContextUpdates(
  dependencies: ReadToolDeps,
  items: readonly ContextItem[],
  locality: Locality,
  known: readonly AttachedContextVersion[],
): Promise<IncrementalAttachedContext> {
  await dependencies.ensureGraph();
  const knownByKey = new Map(known.map((entry) => [versionKey(entry), entry]));
  const parts: string[] = [];
  const sentUuids = new Set<string>();
  const updates: AttachedContextVersion[] = [];
  const removals: string[] = [];
  let used = 0;
  let hiddenCount = 0;
  let unchanged = 0;
  let previouslyKnown = false;
  // Reserve a small truthful header when the payload contains a mix of fresh and already-known
  // pages. It tells the model not to mistake an update for a complete page snapshot.
  const bodyLimit = MAX_CONTEXT_CHARS - UPDATE_HEADER.length;

  for (const item of items.slice(0, 20)) {
    if (!item.metadata && !item.text) continue;
    const collector = new GraphReadCollector(dependencies.policy, locality);
    const key = versionKey(item);
    const earlier = knownByKey.get(key);
    if (earlier !== undefined) previouslyKnown = true;
    const rendered = await renderItem(dependencies, collector, item);
    hiddenCount += collector.hidden;
    if (rendered === '') {
      if (!earlier) continue;
      const separator = parts.length === 0 ? '' : '\n\n';
      const remaining = bodyLimit - used - separator.length;
      if (remaining <= 0) {
        parts.push('[additional selected context omitted: prompt limit reached]');
        break;
      }
      if (UNAVAILABLE_CONTEXT.length > remaining) {
        parts.push(`${UNAVAILABLE_CONTEXT.slice(0, Math.max(0, remaining - 55))}\n[context truncated: prompt limit reached]`);
        // The short notice is still enough to invalidate this old view next time.
        removals.push(key);
        sentUuids.add(item.uuid.toLowerCase());
        break;
      }
      parts.push(UNAVAILABLE_CONTEXT);
      used += separator.length + UNAVAILABLE_CONTEXT.length;
      removals.push(key);
      sentUuids.add(item.uuid.toLowerCase());
      continue;
    }
    const pieces = contextPieces(rendered);
    const version = versionFor(item, pieces);
    const difference = earlier ? changedPieces(pieces, earlier.pieces) : { changed: pieces, removed: 0 };
    if (earlier && difference.changed.length === 0 && difference.removed === 0) {
      unchanged += 1;
      continue;
    }

    const delta = earlier ? changedContextText(rendered, difference.changed, difference.removed) : rendered;

    const separator = parts.length === 0 ? '' : '\n\n';
    const remaining = bodyLimit - used - separator.length;
    if (remaining <= 0) {
      parts.push('[additional selected context omitted: prompt limit reached]');
      break;
    }
    if (delta.length > remaining) {
      parts.push(`${delta.slice(0, Math.max(0, remaining - 55))}\n[context truncated: prompt limit reached]`);
      sentUuids.add(item.uuid.toLowerCase());
      // A partial view is deliberately retried next time rather than remembered as complete.
      break;
    }
    parts.push(delta);
    used += separator.length + delta.length;
    updates.push(version);
    // This is the selected page/block UUID, rather than an over-broad list of unchanged children.
    sentUuids.add(item.uuid.toLowerCase());
  }

  const text = parts.length === 0 ? '' : `${previouslyKnown ? UPDATE_HEADER : ''}${parts.join('\n\n')}`;
  return { output: { text, sentUuids: [...sentUuids], hiddenCount }, updates, removals, unchanged };
}
