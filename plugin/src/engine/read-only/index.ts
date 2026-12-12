import { chainOf, isPage } from '../../../../core/src/graph/graph-entities.ts';
import type { GNode, Ref } from '../../../../core/src/graph/graph-entities.ts';
import { escapeRegularExpression } from '../../../../core/src/shared/string-utils.ts';
import { redactRefs, visibleTo } from '../privacy/index.ts';
import { PluginEngineReadToolError } from './errors.ts';
import type {
  PluginEngineGetPageInput,
  PluginEngineHiddenReference,
  PluginEngineReadContext,
  PluginEngineReadOnlyToolPort,
  PluginEngineReadOnlyToolsOptions,
  PluginEngineReadResult,
  PluginEngineSearchPagesInput,
} from './types.ts';
export { PluginEngineReadToolError } from './errors.ts';
export { pluginEngineReadOnlyToolDefinitions } from './tool-definitions.ts';
export type { PluginEngineAppendRefFactory } from './tool-definitions.ts';

export type {
  PluginEngineGetPageInput,
  PluginEngineHiddenReference,
  PluginEngineReadContext,
  PluginEngineReadOnlyToolPort,
  PluginEngineReadOnlyToolsOptions,
  PluginEngineReadResult,
  PluginEngineSearchPagesInput,
} from './types.ts';

export const MAX_PLUGIN_ENGINE_READ_DEPTH = 20;

/** One visible, already-redacted outline line of a page. */
export type PluginEngineOutlineLine = { uuid: string | null; depth: number; text: string };
export type PluginEnginePageOutline = { title: string; lines: PluginEngineOutlineLine[]; hiddenCount: number };
export const MAX_PLUGIN_ENGINE_PAGE_SEARCH_RESULTS = 50;
export const MAX_PLUGIN_ENGINE_READ_OUTPUT_CHARS = 30_000;
/** Matches the native SDK adapter's beta result cap. Never render a partial page tree. */
export const MAX_PLUGIN_ENGINE_PAGE_BLOCKS = 500;

const MAX_INPUT_TEXT_LENGTH = 300;
const MAX_BLOCK_CHARS = 2_000;
const MAX_CANDIDATE_PAGE_IDS = 200;

type VisibleBlock = { node: GNode; depth: number };

function clipText(value: string, maximumLength: number): string {
  return value.length <= maximumLength ? value : value.slice(0, maximumLength) + '…';
}

function oneLine(value: string, maximumLength: number): string {
  return clipText(value.replace(/[\r\n]+/g, ' ').replace(/[\u0000-\u001F\u007F]/g, ' '), maximumLength);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertInputText(value: unknown, label: string): asserts value is string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_INPUT_TEXT_LENGTH || value.includes('\0')) {
    throw new PluginEngineReadToolError(`${label} must be text from 1 to ${MAX_INPUT_TEXT_LENGTH} characters without a NUL byte`);
  }
}

function boundedInteger(value: unknown, fallback: number, minimum: number, maximum: number, label: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value)) throw new PluginEngineReadToolError(`${label} must be an integer`);
  return Math.min(maximum, Math.max(minimum, value));
}

function readContext(value: unknown): PluginEngineReadContext {
  if (!isRecord(value) || (value.locality !== 'cloud' && value.locality !== 'local')) {
    // Never let an unknown caller type fall through visibleTo()'s local branch.
    throw new PluginEngineReadToolError('Plugin-engine read locality must be "cloud" or "local".');
  }
  if (value.appendRef !== undefined && typeof value.appendRef !== 'function') throw new PluginEngineReadToolError('Plugin-engine append reference callback is invalid.');
  return { locality: value.locality, ...(typeof value.appendRef === 'function' ? { appendRef: value.appendRef as (node: GNode) => string } : {}) };
}

function getPageInput(value: unknown): { title: string; depth: number } {
  if (!isRecord(value)) throw new PluginEngineReadToolError('page input must be an object');
  assertInputText(value.title, 'page title');
  return { title: value.title, depth: boundedInteger(value.depth, 10, 1, MAX_PLUGIN_ENGINE_READ_DEPTH, 'page depth') };
}

function searchPagesInput(value: unknown): { query: string; limit: number } {
  if (!isRecord(value)) throw new PluginEngineReadToolError('page search input must be an object');
  assertInputText(value.query, 'page query');
  return { query: value.query, limit: boundedInteger(value.limit, 20, 1, MAX_PLUGIN_ENGINE_PAGE_SEARCH_RESULTS, 'page result limit') };
}

function result(text: string, sent: ReadonlySet<string>, hiddenCount: number): PluginEngineReadResult {
  const truncated = text.length > MAX_PLUGIN_ENGINE_READ_OUTPUT_CHARS ? text.slice(0, MAX_PLUGIN_ENGINE_READ_OUTPUT_CHARS) + '\n[output truncated]' : text;
  return { text: truncated, sentUuids: [...sent], hiddenCount };
}

function notFoundPage(title: string): PluginEngineReadResult {
  return { text: `No page named "${oneLine(title, MAX_INPUT_TEXT_LENGTH)}".`, sentUuids: [], hiddenCount: 0 };
}

/** Replaces only parsed links to a hidden target, never unrelated text with the same words. */
export function redactHiddenReferences(text: string, hiddenReferences: readonly PluginEngineHiddenReference[]): string {
  return redactRefs(text, hiddenReferences).text;
}

/** Visible raw UUID links become a readable title, never a future tool handle. */
function visibleReferenceText(reference: Ref): string {
  const title = oneLine(reference.title, MAX_INPUT_TEXT_LENGTH).trim();
  if (title === '' || (reference.uuid !== null && title.toLowerCase() === reference.uuid.toLowerCase())) return '[reference]';
  // A page/block title is note data, not markup. Keep it from creating nested wiki links.
  return `[[${title.replaceAll('[[', '［［').replaceAll(']]', '］］')}]]`;
}

function renderReferenceText(text: string, references: readonly Ref[], hiddenReferences: readonly Ref[]): string {
  let rendered = redactHiddenReferences(text, hiddenReferences);
  const hiddenIds = new Set(hiddenReferences.map((reference) => reference.id));
  for (const reference of references) {
    if (hiddenIds.has(reference.id) || !reference.uuid) continue;
    const uuid = escapeRegularExpression(reference.uuid);
    const replacement = visibleReferenceText(reference);
    rendered = rendered.replace(new RegExp(`\\[\\[${uuid}\\]\\]`, 'gi'), replacement);
    rendered = rendered.replace(new RegExp(`\\(\\(${uuid}\\)\\)`, 'gi'), replacement);
  }
  return rendered;
}

function sortedChildren(blocks: readonly GNode[], pageId: number): Map<number, GNode[]> {
  const byParent = new Map<number, GNode[]>();
  const seen = new Set<number>();
  for (const block of blocks) {
    if (block.pageId !== pageId || block.createdFromProperty !== null || block.parentId === null || seen.has(block.id)) continue;
    seen.add(block.id);
    const children = byParent.get(block.parentId) ?? [];
    children.push(block);
    byParent.set(block.parentId, children);
  }
  for (const children of byParent.values()) children.sort((first, second) => (first.order < second.order ? -1 : first.order > second.order ? 1 : first.id - second.id));
  return byParent;
}

function descendants(children: ReadonlyMap<number, readonly GNode[]>, rootId: number, visited = new Set<number>()): number {
  if (visited.has(rootId)) return 0;
  visited.add(rootId);
  let count = 0;
  for (const child of children.get(rootId) ?? []) count += 1 + descendants(children, child.id, visited);
  return count;
}

/**
 * Read-only, bounded native graph tools. These methods are deliberately not a
 * ToolRunner and have no Logseq global: a future runner must separately add
 * content review, event/audit receipts, and user-selected chat routing.
 */
export class PluginEngineReadOnlyTools implements PluginEngineReadOnlyToolPort {
  readonly #options: PluginEngineReadOnlyToolsOptions;

  constructor(options: PluginEngineReadOnlyToolsOptions) {
    if (!options || !options.reader || !options.policy || typeof options.ensureGraph !== 'function') throw new Error('Plugin-engine read tools require reader, policy, and graph guard.');
    this.#options = options;
  }

  async getPage(input: PluginEngineGetPageInput, context: PluginEngineReadContext): Promise<PluginEngineReadResult> {
    const normalizedContext = readContext(context);
    const normalizedInput = getPageInput(input);
    await this.#options.ensureGraph();
    const page = await this.#options.reader.pageByTitle(normalizedInput.title);
    if (!page || !isPage(page) || !this.#visible(page, [], normalizedContext)) return notFoundPage(normalizedInput.title);
    const rendered = await this.#renderPage(page, normalizedInput.depth, normalizedContext);
    const lines = [`Page "${oneLine(page.title, MAX_INPUT_TEXT_LENGTH)}"`];
    for (const { node, depth: blockDepth, text } of rendered.lines) {
      const status = node.status ? `  (status: ${oneLine(node.status, MAX_INPUT_TEXT_LENGTH)})` : '';
      const appendRef = normalizedContext.appendRef?.(node);
      const handle = appendRef ? `  [append-ref:${appendRef}]` : '';
      lines.push(`${'  '.repeat(blockDepth)}- ${text}${status}${handle}`);
    }
    if (rendered.lines.length === 0) lines.push('(no visible blocks)');
    return result(lines.join('\n'), rendered.sent, rendered.hidden);
  }

  /**
   * The same privacy-filtered, reference-redacted outline that `getPage`
   * renders, as structured lines, for a caller that must know which line is
   * which block (for example @ai page context). Null for a hidden or missing page.
   */
  async pageOutline(pageId: number, context: PluginEngineReadContext, depth = MAX_PLUGIN_ENGINE_READ_DEPTH): Promise<PluginEnginePageOutline | null> {
    const normalizedContext = readContext(context);
    if (!Number.isSafeInteger(pageId) || pageId <= 0) throw new PluginEngineReadToolError('Plugin-engine page id must be a positive integer.');
    const maxDepth = boundedInteger(depth, MAX_PLUGIN_ENGINE_READ_DEPTH, 1, MAX_PLUGIN_ENGINE_READ_DEPTH, 'page depth');
    await this.#options.ensureGraph();
    const [page] = await this.#options.reader.byIds([pageId]);
    if (!page || page.id !== pageId || !isPage(page) || !this.#visible(page, [], normalizedContext)) return null;
    const rendered = await this.#renderPage(page, maxDepth, normalizedContext);
    return {
      title: oneLine(page.title, MAX_INPUT_TEXT_LENGTH),
      lines: rendered.lines.map(({ node, depth: lineDepth, text }) => ({ uuid: node.uuid, depth: lineDepth, text })),
      hiddenCount: rendered.hidden,
    };
  }

  async #renderPage(page: GNode, maxDepth: number, context: PluginEngineReadContext): Promise<{ lines: { node: GNode; depth: number; text: string }[]; sent: Set<string>; hidden: number }> {
    const sent = new Set<string>();
    if (page.uuid) sent.add(page.uuid);
    const pageBlocks = await this.#options.reader.pageBlocks(page.id);
    if (pageBlocks.length > MAX_PLUGIN_ENGINE_PAGE_BLOCKS) throw new PluginEngineReadToolError('Plugin-engine page read exceeded the beta block limit.');
    const children = sortedChildren(pageBlocks, page.id);
    const hidden = { count: 0 };
    const visibleBlocks = this.#visibleOutline(children, page.id, [page], maxDepth, context, sent, hidden);
    const hiddenReferences = await this.#hiddenReferences([page, ...visibleBlocks.map((item) => item.node)], context);
    return {
      lines: visibleBlocks.map(({ node, depth }) => ({ node, depth, text: oneLine(renderReferenceText(node.title, node.refs, hiddenReferences), MAX_BLOCK_CHARS) })),
      sent,
      hidden: hidden.count,
    };
  }

  async searchPages(input: PluginEngineSearchPagesInput, context: PluginEngineReadContext): Promise<PluginEngineReadResult> {
    const normalizedContext = readContext(context);
    const normalizedInput = searchPagesInput(input);
    await this.#options.ensureGraph();
    const pageIds = (await this.#options.reader.searchPages(normalizedInput.query)).slice(0, MAX_CANDIDATE_PAGE_IDS);
    const pages = await this.#options.reader.byIds(pageIds);
    const sent = new Set<string>();
    let hiddenCount = 0;
    const lines: string[] = [];
    for (const page of pages) {
      if (!isPage(page)) continue;
      if (!this.#visible(page, [], normalizedContext)) {
        hiddenCount += 1;
        continue;
      }
      if (lines.length >= normalizedInput.limit) break;
      if (page.uuid) sent.add(page.uuid);
      lines.push(`- page "${oneLine(page.title, MAX_INPUT_TEXT_LENGTH)}"`);
    }
    return result(lines.length > 0 ? lines.join('\n') : 'No matching pages.', sent, hiddenCount);
  }

  #visible(node: GNode, chain: GNode[], context: PluginEngineReadContext): boolean {
    return visibleTo(this.#options.policy.evaluate({ node, chain }).visibility, context.locality);
  }

  #visibleOutline(
    children: ReadonlyMap<number, readonly GNode[]>,
    rootId: number,
    rootChain: GNode[],
    maxDepth: number,
    context: PluginEngineReadContext,
    sent: Set<string>,
    hidden: { count: number },
  ): VisibleBlock[] {
    const visibleBlocks: VisibleBlock[] = [];
    const walked = new Set<number>();
    const walk = (parentId: number, chain: GNode[], depth: number, ancestors: ReadonlySet<number>): void => {
      for (const child of children.get(parentId) ?? []) {
        if (walked.has(child.id) || ancestors.has(child.id)) continue;
        walked.add(child.id);
        if (!this.#visible(child, chain, context)) {
          hidden.count += 1 + descendants(children, child.id);
          continue;
        }
        visibleBlocks.push({ node: child, depth });
        if (child.uuid) sent.add(child.uuid);
        if (depth + 1 < maxDepth) walk(child.id, [child, ...chain], depth + 1, new Set([...ancestors, child.id]));
      }
    };
    walk(rootId, rootChain, 0, new Set([rootId]));
    return visibleBlocks;
  }

  async #hiddenReferences(nodes: readonly GNode[], context: PluginEngineReadContext): Promise<Ref[]> {
    const references = new Map<number, Ref>();
    for (const node of nodes) {
      for (const reference of node.refs) references.set(reference.id, reference);
    }
    if (references.size === 0) return [];
    const targets = await this.#options.reader.byIds([...references.keys()]);
    const targetsById = new Map(targets.map((target) => [target.id, target]));
    const hidden: Ref[] = [];
    for (const [id, reference] of references) {
      const target = targetsById.get(id);
      const chain = target ? chainOf(target) : [];
      if (!target || !this.#visible(target, chain, context)) hidden.push(reference);
    }
    return hidden;
  }
}
