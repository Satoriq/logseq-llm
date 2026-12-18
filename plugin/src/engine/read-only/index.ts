import { plainOutput } from '../../../../core/src/tools/plain-output.ts';
import { chainOf, isPage } from '../../../../core/src/graph/graph-entities.ts';
import type { GNode, Ref } from '../../../../core/src/graph/graph-entities.ts';
import { isRecord } from '../../../../core/src/shared/guards.ts';
import { escapeRegularExpression } from '../../../../core/src/shared/string-utils.ts';
import { truncate } from '../../../../core/src/shared/text-format.ts';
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
import { CONTROL_CHARACTERS } from '../../../../core/src/shared/text-patterns.ts';
import { compareByOrder } from '../../../../core/src/graph/block-order.ts';

const LINE_BREAK_RUN = /[\r\n]+/g;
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

const DEFAULT_READ_DEPTH = 10;
const DEFAULT_PAGE_SEARCH_RESULTS = 20;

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

function oneLine(value: string, maximumLength: number): string {
  return truncate(value.replace(LINE_BREAK_RUN, ' ').replace(CONTROL_CHARACTERS, ' '), maximumLength);
}

function assertInputText(value: unknown, subject: string): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.length > MAX_INPUT_TEXT_LENGTH ||
    value.includes('\0')
  ) {
    throw new PluginEngineReadToolError(
      `${subject} must be text from 1 to ${MAX_INPUT_TEXT_LENGTH} characters without a NUL byte`,
    );
  }
}

function boundedInteger(
  value: unknown,
  { subject, fallback, maximum }: { subject: string; fallback: number; maximum: number },
): number {
  if (value === undefined) return fallback;

  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new PluginEngineReadToolError(`${subject} must be an integer`);
  }

  return Math.min(maximum, Math.max(1, value));
}

function readDepth(value: unknown, fallback: number): number {
  return boundedInteger(value, { subject: 'page depth', fallback, maximum: MAX_PLUGIN_ENGINE_READ_DEPTH });
}

function readContext(value: unknown): PluginEngineReadContext {
  if (!isRecord(value) || (value.locality !== 'cloud' && value.locality !== 'local')) {
    // Never let an unknown caller type fall through visibleTo()'s local branch.
    throw new PluginEngineReadToolError('Plugin-engine read locality must be "cloud" or "local".');
  }

  if (value.appendRef !== undefined && typeof value.appendRef !== 'function') {
    throw new PluginEngineReadToolError('Plugin-engine append reference callback is invalid.');
  }

  return {
    locality: value.locality,
    ...(typeof value.appendRef === 'function' ? { appendRef: value.appendRef as (node: GNode) => string } : {}),
  };
}

function getPageInput(value: unknown): { title: string; depth: number } {
  if (!isRecord(value)) throw new PluginEngineReadToolError('page input must be an object');

  assertInputText(value.title, 'page title');
  return {
    title: value.title,
    depth: readDepth(value.depth, DEFAULT_READ_DEPTH),
  };
}

function searchPagesInput(value: unknown): { query: string; limit: number } {
  if (!isRecord(value)) throw new PluginEngineReadToolError('page search input must be an object');

  assertInputText(value.query, 'page query');
  return {
    query: value.query,
    limit: boundedInteger(value.limit, {
      subject: 'page result limit',
      fallback: DEFAULT_PAGE_SEARCH_RESULTS,
      maximum: MAX_PLUGIN_ENGINE_PAGE_SEARCH_RESULTS,
    }),
  };
}

function createReadResult(text: string, sent: ReadonlySet<string>, hiddenCount: number): PluginEngineReadResult {
  const truncated =
    text.length > MAX_PLUGIN_ENGINE_READ_OUTPUT_CHARS
      ? `${text.slice(0, MAX_PLUGIN_ENGINE_READ_OUTPUT_CHARS)}\n[output truncated]`
      : text;
  return { text: truncated, sentUuids: [...sent], hiddenCount };
}

function notFoundPage(title: string): PluginEngineReadResult {
  return plainOutput(`No page named "${oneLine(title, MAX_INPUT_TEXT_LENGTH)}".`);
}

/** Replaces only parsed links to a hidden target, never unrelated text with the same words. */
export function redactHiddenReferences(text: string, hiddenReferences: readonly PluginEngineHiddenReference[]): string {
  return redactRefs(text, hiddenReferences).text;
}

/** Visible raw UUID links become a readable title, never a future tool handle. */
function visibleReferenceText(reference: Ref): string {
  const title = oneLine(reference.title, MAX_INPUT_TEXT_LENGTH).trim();

  if (title === '' || (reference.uuid !== null && title.toLowerCase() === reference.uuid.toLowerCase())) {
    return '[reference]';
  }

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
    if (
      block.pageId !== pageId ||
      block.createdFromProperty !== null ||
      block.parentId === null ||
      seen.has(block.id)
    ) {
      continue;
    }

    seen.add(block.id);
    const children = byParent.get(block.parentId) ?? [];
    children.push(block);
    byParent.set(block.parentId, children);
  }

  for (const children of byParent.values()) {
    children.sort(compareByOrder);
  }

  return byParent;
}

function countDescendants(
  children: ReadonlyMap<number, readonly GNode[]>,
  rootId: number,
  visited = new Set<number>(),
): number {
  if (visited.has(rootId)) return 0;

  visited.add(rootId);
  let count = 0;
  for (const child of children.get(rootId) ?? []) count += 1 + countDescendants(children, child.id, visited);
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
    if (!options || !options.reader || !options.policy || typeof options.ensureGraph !== 'function') {
      throw new Error('Plugin-engine read tools require reader, policy, and graph guard.');
    }

    this.#options = options;
  }

  async getPage(input: PluginEngineGetPageInput, context: PluginEngineReadContext): Promise<PluginEngineReadResult> {
    const normalizedContext = readContext(context);
    const normalizedInput = getPageInput(input);
    await this.#options.ensureGraph();
    const page = await this.#options.reader.pageByTitle(normalizedInput.title);

    if (!page || !isPage(page) || !this.#isVisible(page, [], normalizedContext)) {
      return notFoundPage(normalizedInput.title);
    }

    const rendered = await this.#renderPage(page, normalizedInput.depth, normalizedContext);
    const lines = [`Page "${oneLine(page.title, MAX_INPUT_TEXT_LENGTH)}"`];

    for (const { node, depth: blockDepth, text } of rendered.lines) {
      const status = node.status ? `  (status: ${oneLine(node.status, MAX_INPUT_TEXT_LENGTH)})` : '';
      const appendRef = normalizedContext.appendRef?.(node);
      const handle = appendRef ? `  [append-ref:${appendRef}]` : '';
      lines.push(`${'  '.repeat(blockDepth)}- ${text}${status}${handle}`);
    }

    if (rendered.lines.length === 0) lines.push('(no visible blocks)');

    return createReadResult(lines.join('\n'), rendered.sent, rendered.hidden);
  }

  /**
   * The same privacy-filtered, reference-redacted outline that `getPage`
   * renders, as structured lines, for a caller that must know which line is
   * which block (for example @ai page context). Null for a hidden or missing page.
   */
  async pageOutline(
    pageId: number,
    context: PluginEngineReadContext,
    depth = MAX_PLUGIN_ENGINE_READ_DEPTH,
  ): Promise<PluginEnginePageOutline | null> {
    const normalizedContext = readContext(context);

    if (!Number.isSafeInteger(pageId) || pageId <= 0) {
      throw new PluginEngineReadToolError('Plugin-engine page id must be a positive integer.');
    }

    const maxDepth = readDepth(depth, MAX_PLUGIN_ENGINE_READ_DEPTH);
    await this.#options.ensureGraph();
    const [page] = await this.#options.reader.byIds([pageId]);
    if (!page || page.id !== pageId || !isPage(page) || !this.#isVisible(page, [], normalizedContext)) return null;

    const rendered = await this.#renderPage(page, maxDepth, normalizedContext);
    return {
      title: oneLine(page.title, MAX_INPUT_TEXT_LENGTH),
      lines: rendered.lines.map(({ node, depth: lineDepth, text }) => ({ uuid: node.uuid, depth: lineDepth, text })),
      hiddenCount: rendered.hidden,
    };
  }

  async #renderPage(
    page: GNode,
    maxDepth: number,
    context: PluginEngineReadContext,
  ): Promise<{ lines: { node: GNode; depth: number; text: string }[]; sent: Set<string>; hidden: number }> {
    const pageBlocks = await this.#options.reader.pageBlocks(page.id);

    if (pageBlocks.length > MAX_PLUGIN_ENGINE_PAGE_BLOCKS) {
      throw new PluginEngineReadToolError('Plugin-engine page read exceeded the beta block limit.');
    }

    const children = sortedChildren(pageBlocks, page.id);
    const { visibleBlocks, hiddenCount } = this.#visibleOutline(page, children, { maxDepth, context });
    const shown = [page, ...visibleBlocks.map((item) => item.node)];
    const hiddenReferences = await this.#hiddenReferences(shown, context);
    return {
      lines: visibleBlocks.map(({ node, depth }) => ({
        node,
        depth,
        text: oneLine(renderReferenceText(node.title, node.refs, hiddenReferences), MAX_BLOCK_CHARS),
      })),
      sent: new Set(shown.flatMap((node) => (node.uuid ? [node.uuid] : []))),
      hidden: hiddenCount,
    };
  }

  async searchPages(
    input: PluginEngineSearchPagesInput,
    context: PluginEngineReadContext,
  ): Promise<PluginEngineReadResult> {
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

      if (!this.#isVisible(page, [], normalizedContext)) {
        hiddenCount += 1;
        continue;
      }

      if (lines.length >= normalizedInput.limit) break;
      if (page.uuid) sent.add(page.uuid);

      lines.push(`- page "${oneLine(page.title, MAX_INPUT_TEXT_LENGTH)}"`);
    }

    return createReadResult(lines.length > 0 ? lines.join('\n') : 'No matching pages.', sent, hiddenCount);
  }

  #isVisible(node: GNode, chain: GNode[], context: PluginEngineReadContext): boolean {
    return visibleTo(this.#options.policy.evaluate({ node, chain }).visibility, context.locality);
  }

  #visibleOutline(
    page: GNode,
    children: ReadonlyMap<number, readonly GNode[]>,
    { maxDepth, context }: { maxDepth: number; context: PluginEngineReadContext },
  ): { visibleBlocks: VisibleBlock[]; hiddenCount: number } {
    const visibleBlocks: VisibleBlock[] = [];
    // Each block is shown once, so damaged data with a parent loop cannot recurse forever.
    const walked = new Set<number>([page.id]);
    let hiddenCount = 0;

    const walk = (parentId: number, chain: GNode[], depth: number): void => {
      for (const child of children.get(parentId) ?? []) {
        if (walked.has(child.id)) continue;

        walked.add(child.id);

        if (!this.#isVisible(child, chain, context)) {
          hiddenCount += 1 + countDescendants(children, child.id);
          continue;
        }

        visibleBlocks.push({ node: child, depth });
        if (depth + 1 < maxDepth) walk(child.id, [child, ...chain], depth + 1);
      }
    };

    walk(page.id, [page], 0);
    return { visibleBlocks, hiddenCount };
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
      if (!target || !this.#isVisible(target, chain, context)) hidden.push(reference);
    }

    return hidden;
  }
}
