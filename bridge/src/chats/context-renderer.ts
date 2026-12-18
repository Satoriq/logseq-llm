import { createHash } from 'node:crypto';
import { splitTextUnits } from '../policy/banned-words/index.ts';
import { chainOf, isPage } from '../graph/graph-entities/index.ts';
import type { GNode } from '../graph/graph-entities/index.ts';
import {
  buildTree,
  GraphReadCollector,
  hiddenRefTargets,
  nodeIdTag,
  propertyLines,
  renderOutline,
  tagSuffix,
  timestampLines,
  visibleOutline,
} from '../tools/graph-read-rendering.ts';
import type { GraphReadSession } from '../tools/graph-read-rendering.ts';
import type { PropertyView, ReadToolDeps } from '../tools/graph-read-contracts.ts';
import type { ToolOutput } from '../tools/tool-contracts/index.ts';
import type { ContextItem, Locality } from './chat-store/index.ts';

/** Room kept for the line that says the context was cut. */
const TRUNCATION_NOTE_CHARS = 55;

/** A deliberate "full page" still needs a bounded prompt; tools remain available for more. */
const FULL_TEXT_DEPTH = 20;
export const MAX_CONTEXT_CHARS = 30_000;
const PART_SEPARATOR = '\n\n';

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
  truncated?: boolean;
};

const UPDATE_HEADER = '[Context updates — unchanged outline text was already provided in this chat]\n';
const UNAVAILABLE_CONTEXT =
  '[Previously supplied selected context is no longer available. Do not rely on its earlier contents.]';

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
function changedPieces(
  pieces: readonly ContextPiece[],
  earlier: readonly string[],
): { changed: ContextPiece[]; removed: number } {
  const remaining = new Map<string, number>();
  for (const earlierPiece of earlier) remaining.set(earlierPiece, (remaining.get(earlierPiece) ?? 0) + 1);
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
  const firstLine = rendered.split('\n')[0] ?? '';
  const label = firstLine === '' ? 'Selected context' : firstLine;
  const body = changed.map((piece) => piece.text).filter((text) => text !== label);

  if (removed > 0) {
    body.push(
      `[${removed} previously supplied ${removed === 1 ? 'piece was' : 'pieces were'} changed or removed; use the current page if it matters.]`,
    );
  }

  return `${label}\n[Changed parts]${body.length > 0 ? `\n${body.join('\n')}` : ''}`;
}

function fullPropertyView(dependencies: ReadToolDeps): PropertyView {
  return dependencies.propertyMode ?? 'names';
}

async function renderPage(session: GraphReadSession, page: GNode, item: ContextItem): Promise<string> {
  const { dependencies, collector } = session;
  if (!collector.isVisible(page, [])) return '';

  collector.markSent(page);
  const refs = await hiddenRefTargets(dependencies, collector, [page]);
  const lines: string[] = [];

  if (item.metadata) {
    lines.push(`Page "${page.title}"${tagSuffix(page, refs)}${nodeIdTag(page, false)}`);
    lines.push(...propertyLines(page, '', refs), ...timestampLines(page, ''));
  }

  if (!item.text) return lines.join('\n');
  if (!item.metadata) lines.push(`Page text "${page.title}"${nodeIdTag(page, false)}`);

  const tree = buildTree(page, await dependencies.reader.pageBlocks(page.id));
  const outline = visibleOutline(tree, { id: page.id, chain: [page], maxDepth: FULL_TEXT_DEPTH }, collector);
  const body = await renderOutline(session, outline, {
    view: fullPropertyView(dependencies),
    includeIds: false,
    fullText: true,
  });
  lines.push(...(body.length > 0 ? body : ['(no visible blocks)']));
  return lines.join('\n');
}

async function renderBlock(session: GraphReadSession, block: GNode, item: ContextItem): Promise<string> {
  const { dependencies, collector } = session;
  const parents = chainOf(block);
  if (!collector.isVisible(block, parents)) return '';

  const page = parents.at(-1);
  if (!page || !isPage(page)) return '';

  collector.markSent(block);
  const refs = await hiddenRefTargets(dependencies, collector, [block, ...parents]);
  const lines: string[] = [];

  if (item.metadata) {
    lines.push(`Block on page "${page.title}"${tagSuffix(block, refs)}${nodeIdTag(block, false)}`);
    lines.push(...propertyLines(block, '', refs), ...timestampLines(block, ''));
  }

  if (!item.text) return lines.join('\n');
  if (!item.metadata) lines.push(`Block text on page "${page.title}"${nodeIdTag(block, false)}`);

  const tree = buildTree(page, await dependencies.reader.pageBlocks(page.id));
  const root = { id: block.id, chain: [block, ...parents], maxDepth: FULL_TEXT_DEPTH };
  const children = visibleOutline(tree, root, collector);
  // The selected block always has its property values, matching get_block. Its descendants use
  // the configured normal property view, matching a page read.
  const view = fullPropertyView(dependencies);
  lines.push(
    ...(await renderOutline(session, [{ node: block, depth: 0 }], {
      view: 'values',
      includeIds: false,
      fullText: true,
    })),
  );
  lines.push(...(await renderOutline(session, children, { view, includeIds: false, fullText: true, indent: '  ' })));
  return lines.join('\n');
}

/** Render one selected page/block after its UUID has crossed the untrusted panel boundary. */
async function renderItem(session: GraphReadSession, item: ContextItem): Promise<string> {
  if (!item.metadata && !item.text) return '';

  const node = (await session.dependencies.reader.byUuids([item.uuid]))[0];
  if (!node || node.createdFromProperty !== null) return '';

  const output = await (isPage(node) ? renderPage(session, node, item) : renderBlock(session, node, item));
  if (!output || !item.source) return output;

  const label = { main: 'Current', sidebar: 'Sidebar', pin: 'Pinned' }[item.source];
  return `[${label}] ${output}`;
}

/** Joins context parts up to a character limit, and says so when something was cut or left out. */
class ContextBudget {
  readonly #parts: string[] = [];
  readonly #limit: number;
  #used = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  get text(): string {
    return this.#parts.join(PART_SEPARATOR);
  }

  add(part: string): 'added' | 'truncated' | 'omitted' {
    const separatorChars = this.#parts.length === 0 ? 0 : PART_SEPARATOR.length;
    const remaining = this.#limit - this.#used - separatorChars;

    if (remaining <= 0 || (part.length > remaining && remaining < TRUNCATION_NOTE_CHARS)) return 'omitted';

    if (part.length > remaining) {
      const kept = part.slice(0, Math.max(0, remaining - TRUNCATION_NOTE_CHARS));
      this.#parts.push(`${kept}\n[context truncated: prompt limit reached]`);
      return 'truncated';
    }

    this.#parts.push(part);
    this.#used += separatorChars + part.length;
    return 'added';
  }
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
  const budget = new ContextBudget(MAX_CONTEXT_CHARS);

  for (const item of items) {
    const rendered = await renderItem({ dependencies, collector }, item);
    if (rendered !== '' && budget.add(rendered) !== 'added') break;
  }

  return collector.output(budget.text);
}

/** What to send for one item compared with what this recipient already has. */
type ItemChange =
  | { kind: 'none' }
  | { kind: 'unchanged' }
  | { kind: 'unavailable' }
  | { kind: 'changed'; text: string; version: AttachedContextVersion };

function itemChange(item: ContextItem, rendered: string, earlier: AttachedContextVersion | undefined): ItemChange {
  if (rendered === '') return { kind: earlier ? 'unavailable' : 'none' };

  const pieces = contextPieces(rendered);
  const version = versionFor(item, pieces);
  // Open pages are metadata-only unless the user explicitly requests text for this turn.
  if (!earlier || item.source === 'main' || item.source === 'sidebar') {
    return { kind: 'changed', text: rendered, version };
  }

  const { changed, removed } = changedPieces(pieces, earlier.pieces);
  if (changed.length === 0 && removed === 0) return { kind: 'unchanged' };

  return { kind: 'changed', text: changedContextText(rendered, changed, removed), version };
}

/** Collects the parts to send and what may be remembered once they are delivered. */
class ContextUpdateCollector {
  // Reserve a small truthful header when the payload contains a mix of fresh and already-known
  // pages. It tells the model not to mistake an update for a complete page snapshot.
  readonly #budget: ContextBudget;
  #truncated = false;
  constructor(maxChars = MAX_CONTEXT_CHARS) {
    this.#budget = new ContextBudget(Math.max(0, maxChars - UPDATE_HEADER.length));
  }
  readonly #sentUuids = new Set<string>();
  readonly #updates: AttachedContextVersion[] = [];
  readonly #removals: string[] = [];
  #unchanged = 0;

  /** False when the prompt limit is reached and later items must be left out. */
  add(item: ContextItem, change: ItemChange): boolean {
    if (change.kind === 'none') return true;

    if (change.kind === 'unchanged') {
      this.#unchanged += 1;
      return true;
    }

    const result = this.#budget.add(change.kind === 'unavailable' ? UNAVAILABLE_CONTEXT : change.text);
    if (result !== 'added') this.#truncated = true;
    if (result === 'omitted') return false;

    // This is the selected page/block UUID, rather than an over-broad list of unchanged children.
    this.#sentUuids.add(item.uuid.toLowerCase());
    // Even a cut notice is enough to invalidate this old view next time. A partial view of a changed
    // item is deliberately retried next time rather than remembered as complete.
    if (change.kind === 'unavailable') this.#removals.push(versionKey(item));
    else if (result === 'added') this.#updates.push(change.version);

    return result === 'added';
  }

  result({ header, hiddenCount }: { header: string; hiddenCount: number }): IncrementalAttachedContext {
    const body = this.#budget.text;
    return {
      output: { text: body === '' ? '' : `${header}${body}`, sentUuids: [...this.#sentUuids], hiddenCount },
      updates: this.#updates,
      removals: this.#removals,
      unchanged: this.#unchanged,
      ...(this.#truncated ? { truncated: true } : {}),
    };
  }
}

/**
 * Renders only page/block views that are new or changed since this recipient last saw them.
 * The remembered state contains UUIDs, requested view flags and hashes only—never graph text.
 */
export async function renderAttachedContextUpdates(
  dependencies: ReadToolDeps,
  items: readonly ContextItem[],
  recipient: {
    locality: Locality;
    maxChars?: number;
    known: readonly AttachedContextVersion[];
    stage?: (stage: 'ensure-graph' | 'render-item' | 'collect-updates') => void;
  },
): Promise<IncrementalAttachedContext> {
  recipient.stage?.('ensure-graph');
  await dependencies.ensureGraph();
  recipient.stage?.('collect-updates');
  const knownByKey = new Map(recipient.known.map((entry) => [versionKey(entry), entry]));
  const updates = new ContextUpdateCollector(recipient.maxChars);
  let hiddenCount = 0;
  let hasKnownItem = false;

  for (const item of items) {
    if (!item.metadata && !item.text) continue;

    const collector = new GraphReadCollector(dependencies.policy, recipient.locality);
    const earlier = knownByKey.get(versionKey(item));
    hasKnownItem ||= earlier !== undefined && item.source !== 'main' && item.source !== 'sidebar';
    recipient.stage?.('render-item');
    const rendered = await renderItem({ dependencies, collector }, item);
    recipient.stage?.('collect-updates');
    hiddenCount += collector.hidden;
    if (!updates.add(item, itemChange(item, rendered, earlier))) break;
  }

  return updates.result({ header: hasKnownItem ? UPDATE_HEADER : '', hiddenCount });
}
