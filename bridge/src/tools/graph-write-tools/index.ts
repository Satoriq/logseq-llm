import { randomUUID } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ApprovalView } from '../../approvals/approval-queue/index.ts';
import { chainOf, formatDateTime, formatJournalDay, isPage, resultItems } from '../../graph/graph-entities/index.ts';
import type { GNode, PropEntry, PropertyInfo } from '../../graph/graph-entities/index.ts';
import { ednString } from '../../graph/edn-serialization.ts';
import { GraphError, isUuid } from '../../graph/graph-reader/index.ts';
import { ACCESS_PROPERTY, isNoLessRestrictive, PRIVATE_TAG, visibleTo } from '../../policy/privacy-policy/index.ts';
import { HIDDEN_MARK } from '../../policy/privacy-redaction.ts';
import { cliMessage, resultIds } from '../cli-result-utils.ts';
import { cardValue, ednKeyword } from '../graph-write-properties.ts';
import { linkedPageTitles, MAX_OUTLINE_CHARACTERS, mentionsTag, normalizeOutline, quoteText, tagsEdn, tagsIn, webLinkWarnings } from '../graph-write-text.ts';
import type { CliRequest, CliResult } from '../logseq-cli/index.ts';
import { canSet, parseDateTime, parseDay, resolveProperty, SETTABLE_TYPES } from '../graph-properties.ts';
import { argString, ToolInputError } from '../tool-contracts/index.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../tool-contracts/index.ts';
import type { LocalTool } from '../tool-runner/index.ts';
import type { GraphWrites, Prepared, SaveChatInput, WriteToolDeps } from './types.ts';

export type { GraphActions, OwnBlocks, SaveChatInput, WriteToolDeps } from './types.ts';

/**
 * Write tools. Nothing is written until you click Apply on the card in the panel:
 *   check (target visible to this model, graph in writeGraphs, content rules)
 *   → preview (CLI --dry-run where the CLI supports it, otherwise built from a read)
 *   → approval card → Apply runs exactly the previewed command → result back to the model.
 * The top block of whatever the AI writes is tagged #ai (config "aiTag"); blocks under an
 * already-tagged block are not tagged again, so a poem keeps one tag on its title.
 */

export const DEFAULT_AI_TAG = 'ai';
/** On every saved chat's page. */
export const CHAT_TAG = 'AIChat';
const COMMENT_TAG = 'Comment';
export const MARK_TOOL = 'mark_page';
const TAG_NAME_RE = /^[^\n"\\[\]]{1,80}$/;
const PROPERTY_NAME_RE = /^[^\n\r"\\[\]]{1,80}$/;

const STATUS_IDENT = 'logseq.property/status';

const MAX_REMOVE = 100;
/** Edits in one card: enough to tag or retag a large set of blocks at once. */
const MAX_BLOCK_EDITS = 200;
/** Page updates in one card. */
const MAX_PAGE_UPDATES = 100;
const PAGE_UPDATE_FIELDS = {
  add_tags: { type: 'array', items: { type: 'string' }, maxItems: 20 },
  remove_tags: { type: 'array', items: { type: 'string' }, maxItems: 20 },
  set_properties: { type: 'object', description: 'Property name to value, for existing ordinary properties' },
  remove_properties: { type: 'array', items: { type: 'string' }, maxItems: 20 },
};

const ADDITIONS = new Set(['insert_blocks', 'create_task', 'create_page']);
const DELETIONS = new Set(['remove_blocks', 'remove_pages']);
/** These flows actually write #ai. Deletes and privacy marks must not create an unrelated tag. */
const AI_TAG_WRITES = new Set(['insert_blocks', 'update_blocks', 'create_task', 'create_page', 'remember', 'save_chat']);

/** Thrown when you Abort a batch part-way. */
class AbortedApply extends Error {
  readonly done: number;
  readonly total: number;
  constructor(done: number, total: number) {
    super(`stopped after ${done} of ${total}`);
    this.done = done;
    this.total = total;
  }
}

/** Auto-applied edits and deletes wait this long, so you can Abort them. */
export const AUTO_GRACE_MS = 2000;

export { normalizeOutline } from '../graph-write-text.ts';

export function writeTools(deps: WriteToolDeps): ToolDef[] {
  return graphWrites(deps).tools;
}

export function graphWrites(deps: WriteToolDeps): GraphWrites {
  const tagChecked = new Set<string>();

  const writable = (): string => {
    if (deps.graph === null || !deps.writeGraphs.includes(deps.graph)) {
      throw new ToolInputError(
        deps.graph === null
          ? 'Writes are turned off (no graph configured).'
          : `Writes are turned off for the graph "${deps.graph}". The user can allow them in the plugin settings, under Privacy rules.`,
      );
    }
    return deps.graph;
  };

  const aiTag = deps.aiTag ?? DEFAULT_AI_TAG;
  const tagExists = async (graph: string, name: string): Promise<boolean> => {
    const cliResult = await deps.run({ command: ['search', 'tag'], graph, options: { content: name } });
    if (!cliResult.ok) throw new GraphError('cli', cliMessage(cliResult));
    return resultItems(cliResult.json).some((item) => String(item['block/title'] ?? item.title ?? '').toLowerCase() === name.toLowerCase());
  };

  /** A tag has to exist before it's used. */
  const createTag = async (graph: string, name: string): Promise<void> => {
    if (await tagExists(graph, name)) return;
    const cliResult = await deps.run({ command: ['upsert', 'tag'], graph, allowWrite: true, options: { name } });
    if (!cliResult.ok) throw new Error(`couldn't create the tag "${name}": ${cliMessage(cliResult)}`);
  };

  /** EDN that sets ai-access, creating the property if this graph doesn't have it yet. */
  const accessEdn = async (graph: string, value: string): Promise<string> => {
    const findAccessProperty = async (): Promise<PropertyInfo | undefined> => [...(await deps.reader.properties()).values()].find((property) => !property.builtIn && property.title.toLowerCase() === ACCESS_PROPERTY);
    let accessProperty = await findAccessProperty();
    if (!accessProperty) {
      const cliResult = await deps.run({ command: ['upsert', 'property'], graph, allowWrite: true, options: { name: ACCESS_PROPERTY, type: 'default', cardinality: 'one' } });
      if (!cliResult.ok) throw new Error(`couldn't create the "${ACCESS_PROPERTY}" property: ${cliMessage(cliResult)}`);
      deps.reader.dropPropertyCache();
      accessProperty = await findAccessProperty();
      if (!accessProperty) throw new Error(`the "${ACCESS_PROPERTY}" property wasn't created`);
    }
    return `{${ednKeyword(accessProperty.ident)} ${ednString(value)}}`;
  };

  /** The AI tag must exist before it's used; in a writable graph the bridge creates it once. */
  const ensureTag = async (graph: string): Promise<void> => {
    if (tagChecked.has(graph)) return;
    if (!(await tagExists(graph, aiTag))) {
      const cliResult = await deps.run({ command: ['upsert', 'tag'], graph, allowWrite: true, options: { name: aiTag } });
      if (!cliResult.ok) {
        throw new ToolInputError(`The tag "${aiTag}" doesn't exist and couldn't be created (${cliMessage(cliResult)}). The user can create it with: logseq upsert tag --graph="${graph}" --name=${aiTag}`);
      }
      void deps.audit?.record({ kind: 'write', chatId: 'bridge', tool: 'create_ai_tag', outcome: 'applied' });
    }
    tagChecked.add(graph);
  };

  /** True if the block, a parent, or the page already carries the AI tag. */
  const underAiTag = (nodes: readonly GNode[]): boolean =>
    nodes.some((node) => node.tags.some((tag) => tag.title.toLowerCase() === aiTag.toLowerCase()));

  /** One query for all of them. Hidden and missing read the same, so a refusal says nothing about what's there. */
  const visibleBlocks = async (uuids: string[], ctx: ToolContext): Promise<{ node: GNode; chain: GNode[] }[]> => {
    for (const uuid of uuids) if (!isUuid(uuid)) throw new ToolInputError('"uuid" must be a block uuid');
    const nodes = await deps.reader.byUuids(uuids);
    return uuids.map((uuid) => {
      const node = nodes.find((candidateNode) => candidateNode.uuid?.toLowerCase() === uuid.toLowerCase());
      const missing = new ToolInputError(`No block with id ${uuid}.`);
      if (!node || node.createdFromProperty !== null || isPage(node)) throw missing;
      const chain = chainOf(node);
      if (!visibleTo(deps.policy.evaluate({ node, chain }).visibility, ctx.locality)) throw missing;
      return { node, chain };
    });
  };

  const visibleBlock = async (uuid: string, ctx: ToolContext): Promise<{ node: GNode; chain: GNode[] }> =>
    (await visibleBlocks([uuid], ctx))[0] as { node: GNode; chain: GNode[] };

  /** A tag/property can have a name too, but only a normal graph page is a valid page-write target. */
  const regularPage = (node: GNode): boolean => isPage(node) && node.name !== null && node.ident === null;

  const visiblePage = async (title: string, ctx: ToolContext): Promise<GNode> => {
    const page = await deps.reader.pageByTitle(title);
    if (!page || !regularPage(page) || !visibleTo(deps.policy.evaluate({ node: page, chain: [] }).visibility, ctx.locality)) {
      throw new ToolInputError(`No page named "${title}". (Use create_page first if it should be new.)`);
    }
    return page;
  };

  type MovePosition = 'last-child' | 'first-child' | 'after';
  type MoveInput = { uuid: string; page?: string; parentUuid?: string; position: MovePosition };
  type MovePlan = {
    input: MoveInput;
    node: GNode;
    chain: GNode[];
    sourcePage: GNode;
    destinationPage: GNode;
    anchor?: { node: GNode; chain: GNode[] };
    descendants: { node: GNode; chain: GNode[] }[];
  };

  /** The full source subtree, including descendants a model may not currently see. */
  const moveSubtree = async (root: GNode, rootChain: GNode[]): Promise<{ node: GNode; chain: GNode[] }[]> => {
    const page = rootChain.at(-1);
    if (!page || !isPage(page)) throw new ToolInputError('The source block no longer has a page. Read it again first.');
    const blocks = (await deps.reader.pageBlocks(page.id)).filter((block) => block.createdFromProperty === null);
    const children = new Map<number, GNode[]>();
    for (const block of blocks) {
      if (block.parentId === null) continue;
      children.set(block.parentId, [...(children.get(block.parentId) ?? []), block]);
    }
    const subtreeNodes: { node: GNode; chain: GNode[] }[] = [];
    const walkSubtree = (node: GNode, chain: GNode[]): void => {
      subtreeNodes.push({ node, chain });
      for (const child of children.get(node.id) ?? []) walkSubtree(child, [node, ...chain]);
    };
    walkSubtree(root, rootChain);
    return subtreeNodes;
  };

  /**
   * Check every moved node under its current and proposed parent chain. This catches a move that
   * would remove a restrictive parent/page tag and make a formerly local-only child cloud-visible.
   */
  const inspectMove = async (moveInput: MoveInput, toolContext: ToolContext): Promise<MovePlan> => {
    const { node, chain } = await visibleBlock(moveInput.uuid, toolContext);
    const sourcePage = chain.at(-1);
    if (!sourcePage || !regularPage(sourcePage)) throw new ToolInputError(`No block with id ${moveInput.uuid}.`);
    let destinationPage: GNode;
    let anchor: MovePlan['anchor'];
    let destinationChain: GNode[];
    if (moveInput.page !== undefined) {
      if (moveInput.position === 'after') throw new ToolInputError('"after" needs "parent_uuid"');
      destinationPage = await visiblePage(moveInput.page, toolContext);
      destinationChain = [destinationPage];
    } else {
      const targetBlock = await visibleBlock(moveInput.parentUuid as string, toolContext);
      destinationPage = targetBlock.chain.at(-1) as GNode;
      anchor = targetBlock;
      // "after" means a sibling of the anchor, not a child of it.
      destinationChain = moveInput.position === 'after' ? targetBlock.chain : [targetBlock.node, ...targetBlock.chain];
    }
    const descendants = await moveSubtree(node, chain);
    const descendantIds = new Set(descendants.map(({ node: descendant }) => descendant.id));
    if (anchor && descendantIds.has(anchor.node.id)) {
      throw new ToolInputError('A block cannot be moved into or after itself or one of its descendants.');
    }
    const cloneForDestination = (candidate: GNode): GNode => (isPage(candidate) ? candidate : { ...candidate, pageId: destinationPage.id });
    const newRootChain = destinationChain.map(cloneForDestination);
    for (const subtreeEntry of descendants) {
      const currentVisibility = deps.policy.evaluate({ node: subtreeEntry.node, chain: subtreeEntry.chain }).visibility;
      if (!visibleTo(currentVisibility, toolContext.locality)) {
        throw new ToolInputError('This move includes a descendant this AI cannot see, so it cannot safely move the subtree.');
      }
      // Rebuild the proposed chain by replacing the source-root prefix with the destination one.
      const sourceIndex = subtreeEntry.chain.findIndex((candidate) => candidate.id === node.id);
      const belowRoot = sourceIndex === -1 ? [] : subtreeEntry.chain.slice(0, sourceIndex + 1).map(cloneForDestination);
      const proposedChain = subtreeEntry.node.id === node.id ? newRootChain : [...belowRoot, ...newRootChain];
      const proposedVisibility = deps.policy.evaluate({ node: cloneForDestination(subtreeEntry.node), chain: proposedChain }).visibility;
      if (!isNoLessRestrictive(proposedVisibility, currentVisibility)) {
        throw new ToolInputError('This move would loosen the privacy scope of a block or descendant, so it is not allowed.');
      }
    }
    return { input: moveInput, node, chain, sourcePage, destinationPage, ...(anchor ? { anchor } : {}), descendants };
  };

  /** Every ordinary content node on a page, with a complete chain built from one flat page read. */
  const pageSubtree = async (page: GNode): Promise<{ node: GNode; chain: GNode[] }[]> => {
    const blocks = (await deps.reader.pageBlocks(page.id)).filter((block) => block.createdFromProperty === null);
    const children = new Map<number, GNode[]>();
    for (const block of blocks) {
      if (block.parentId === null) continue;
      children.set(block.parentId, [...(children.get(block.parentId) ?? []), block]);
    }
    const pageNodes: { node: GNode; chain: GNode[] }[] = [{ node: page, chain: [] }];
    const walkSubtree = (parent: GNode, chain: GNode[]): void => {
      for (const child of children.get(parent.id) ?? []) {
        pageNodes.push({ node: child, chain });
        walkSubtree(child, [child, ...chain]);
      }
    };
    walkSubtree(page, [page]);
    return pageNodes;
  };

  /** A page-name change also changes namespace/regex rule matches for every descendant. */
  const inspectRename = async (oldTitle: string, newTitle: string, toolContext: ToolContext): Promise<{ page: GNode; next: GNode }> => {
    const page = await visiblePage(oldTitle, toolContext);
    if (newTitle === '' || newTitle.length > 300 || /[\0\r\n]/.test(newTitle)) throw new ToolInputError('"new_title" must be 1 to 300 characters on one line');
    if (page.title === newTitle) throw new ToolInputError('The page already has that title.');
    const collision = await deps.reader.pageByTitle(newTitle);
    if (collision && collision.id !== page.id) throw new ToolInputError(`A page or graph entity named "${newTitle}" already exists.`);
    // A tag is matched by its title wherever it is used, not only on its own page.
    if (page.ident?.includes('class/') && (deps.policy.tagWrite(page.title) !== 'normal' || deps.policy.tagWrite(newTitle) !== 'normal')) {
      throw new ToolInputError('A privacy tag can only be added to notes; only the user may rename it or change its schema.');
    }
    const renamedPage = { ...page, title: newTitle, name: newTitle.toLowerCase() };
    for (const pageEntry of await pageSubtree(page)) {
      const currentVisibility = deps.policy.evaluate({ node: pageEntry.node, chain: pageEntry.chain }).visibility;
      if (!visibleTo(currentVisibility, toolContext.locality)) {
        throw new ToolInputError('This page contains a block this AI cannot see, so it cannot safely rename the page.');
      }
      const proposedNode = pageEntry.node.id === page.id ? renamedPage : pageEntry.node;
      const proposedChain = pageEntry.chain.map((node) => (node.id === page.id ? renamedPage : node));
      const proposedVisibility = deps.policy.evaluate({ node: proposedNode, chain: proposedChain }).visibility;
      if (!isNoLessRestrictive(proposedVisibility, currentVisibility)) {
        throw new ToolInputError('This page name would loosen the privacy scope of the page or one of its blocks, so it is not allowed.');
      }
    }
    return { page, next: renamedPage };
  };

  const cleanTagName = (value: unknown, field: string): string => {
    if (typeof value !== 'string') throw new ToolInputError(`"${field}" must be a tag name`);
    const name = value.trim().replace(/^#/, '').replace(/^\[\[(.*)\]\]$/, '$1').trim();
    if (!TAG_NAME_RE.test(name)) throw new ToolInputError(`"${field}" is not a valid tag name`);
    return name;
  };

  /**
   * Tag lookup is privacy filtered too: a hidden tag stays indistinguishable from a missing tag.
   * One exception: adding one of the user's privacy tags (#private, say) only tightens privacy,
   * and the tag is hidden from models that may not read its notes, so it resolves for that.
   */
  const visibleTag = async (name: string, ctx: ToolContext, addingPrivacyTag = false): Promise<GNode> => {
    const tagIds = await deps.reader.searchTags(name);
    const tagNode = (await deps.reader.byIds(tagIds.slice(0, 100))).find((node) => node.title.toLowerCase() === name.toLowerCase() && node.ident?.includes('.class/'));
    if (!tagNode) throw new ToolInputError(`No tag named "${name}".`);
    if (!addingPrivacyTag && !visibleTo(deps.policy.evaluate({ node: tagNode, chain: [] }).visibility, ctx.locality)) throw new ToolInputError(`No tag named "${name}".`);
    return tagNode;
  };

  const schemaPropertyNames = async (value: unknown, field: string): Promise<string[]> => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value) || value.length > 30) throw new ToolInputError(`"${field}" must be a list of at most 30 property names`);
    const properties = await deps.reader.properties();
    const names: string[] = [];
    for (const propertyName of value) {
      if (typeof propertyName !== 'string' || propertyName.trim() === '') throw new ToolInputError(`every "${field}" entry must be a property name`);
      const property = resolveProperty(properties, propertyName);
      if (!property) throw new ToolInputError(`There is no property "${propertyName}".`);
      if (deps.policy.isProtectedProperty(property.title)) throw new ToolInputError(`"${property.title}" is one of the user's privacy properties and cannot be put in an AI-managed tag schema.`);
      if (!names.some((name) => name.toLowerCase() === property.title.toLowerCase())) names.push(property.title);
    }
    return names;
  };

  const linkWarnings = webLinkWarnings;

  /** Content rules for anything the AI writes. Returns warnings for the card. */
  const checkContent = async (text: string, ctx: ToolContext): Promise<string[]> => {
    if (text.toLowerCase().includes(HIDDEN_MARK)) {
      throw new ToolInputError(`The text contains "${HIDDEN_MARK}". That marks something the user's privacy settings hide from you; writing it would overwrite the real content. Leave that part out or ask the user.`);
    }
    for (const propertyMatch of text.matchAll(/^\s*(?:-\s+)?([^\s:][^:\n]*?)\s*::/gm)) {
      if (deps.policy.isProtectedProperty(propertyMatch[1] as string)) throw new ToolInputError(`The "${propertyMatch[1]}" property is the user's privacy setting; only the user may set it.`);
    }
    return contentWarnings(text, ctx);
  };

  /** What you should know before this text goes into your notes. */
  /**
   * For text going into a block. A tag in text only counts once you edit that block in Logseq, but
   * then it does, and on a Cloud list it would loosen a note. `had`: tags the block already carries.
   * Memories can name tags: they say how your notes are organized, and they always get a card.
   */
  const refuseTags = (text: string, existingTags: readonly string[] = []): void => {
    const existingTagNames = new Set(existingTags.map((tag) => tag.toLowerCase()));
    for (const tagName of tagsIn(text)) {
      const permission = deps.policy.tagWrite(tagName);
      if (permission === 'blocked' && !existingTagNames.has(tagName.toLowerCase())) {
        throw new ToolInputError(`#${tagName} can make notes more visible under the user's privacy rules, so only the user may add or remove it.`);
      }
      // A Local/None tag (including #private) only makes a note less visible. It is safe for the
      // model to add one in text, but the existing drop guard below still prevents removing it.
    }
  };

  const contentWarnings = async (text: string, ctx: ToolContext): Promise<string[]> => {
    const warnings = linkWarnings(text);
    for (const title of linkedPageTitles(text)) {
      const page = await deps.reader.pageByTitle(title);
      if (!page) continue; // new pages are reported by the dry run / below
      if (!visibleTo(deps.policy.evaluate({ node: page, chain: [] }).visibility, ctx.locality)) {
        warnings.push(`Links to "${title}", a page this AI can't see.`);
      }
    }
    return warnings;
  };

  const newPagesIn = async (text: string): Promise<string[]> => {
    const newPageTitles: string[] = [];
    for (const title of linkedPageTitles(text)) if (!(await deps.reader.pageByTitle(title))) newPageTitles.push(title);
    return newPageTitles;
  };

  const run = async (request: Omit<CliRequest, 'allowWrite'>): Promise<CliResult> => deps.run({ ...request, allowWrite: true });

  const uuidsOf = async (ids: number[]): Promise<string[]> => {
    if (ids.length === 0) return [];
    return (await deps.reader.byIds(ids)).map((node) => node.uuid).filter((uuid): uuid is string => uuid !== null);
  };

  /** Shared flow: prepare → card → apply or not → tell the model. */
  const withApproval = (toolName: string, prepareTool: (toolArguments: Record<string, unknown>, toolContext: ToolContext, graph: string) => Promise<Prepared>) =>
    async (toolArguments: Record<string, unknown>, toolContext: ToolContext): Promise<ToolOutput> => {
      if (!toolContext.approve) throw new ToolInputError('Writes need the Logseq AI panel, where you approve them.');
      await deps.ensureGraph();
      const graph = writable();
      if (AI_TAG_WRITES.has(toolName)) await ensureTag(graph);
      const prepared = await prepareTool(toolArguments, toolContext, graph);
      const autoApproveSettings = toolContext.auto ?? (await deps.autoApprove?.()) ?? null;
      const autoApplyMode = autoApproveSettings ? 'none' : (deps.autoApply ?? 'none');
      const hasNoWarnings = prepared.approval.warnings.length === 0;
      // Additions skip the card only when it would show no warnings (links, images, new pages, hidden refs).
      let shouldAutoApprove = autoApplyMode === 'all' || ((autoApplyMode === 'additions' || autoApplyMode === 'own') && ADDITIONS.has(toolName) && hasNoWarnings);
      // The boxes cover blocks, tasks and pages, never memory, and a warning always gets the card.
      const autoApproveCategory = ADDITIONS.has(toolName) ? 'writes' : toolName === 'update_blocks' ? 'edits' : DELETIONS.has(toolName) ? 'deletes' : null;
      if (autoApproveSettings && autoApproveCategory && autoApproveSettings[autoApproveCategory] && hasNoWarnings) shouldAutoApprove = true;
      // "own": edits/deletes skip it too, if every block they touch was added by the AI in this chat.
      if (!shouldAutoApprove && autoApplyMode === 'own' && hasNoWarnings && toolContext.chatId && deps.own && prepared.ownTargets && prepared.ownTargets.length > 0) {
        const ownBlockIds = await deps.own.list(toolContext.chatId);
        shouldAutoApprove = prepared.ownTargets.every((uuid) => ownBlockIds.has(uuid.toLowerCase()));
      }
      try {
        // Edits/deletes get a short window to Abort when they're applied without a click.
        const graceMs = ADDITIONS.has(toolName) ? 0 : AUTO_GRACE_MS;
        const { view: approvalView, decision } = await toolContext.approve({ ...prepared.approval, graceMs, ...(shouldAutoApprove ? { auto: true } : {}) });
        const recordResolution = (outcome: 'applied' | 'rejected' | 'failed' | 'aborted', detail: string, targetUuids: string[]): void => {
          toolContext.resolved?.(approvalView as ApprovalView, outcome, detail);
          void deps.audit?.record({ kind: 'write', chatId: toolContext.chatId ?? 'cli', ...(toolContext.turnId ? { turnId: toolContext.turnId } : {}), ...(toolContext.client ? { client: toolContext.client } : {}), tool: toolName, outcome, targetUuids, locality: toolContext.locality });
        };
        if (decision.decision !== 'apply') {
          const why =
            decision.reason === 'timeout'
              ? 'No answer from the user within the time limit; nothing was changed.'
              : decision.reason === 'no-panel'
                ? "The user can't see approval cards right now (their Logseq AI panel isn't open on this chat or needs an update); nothing was changed. Tell them, and don't retry until they say so."
              : decision.reason === 'aborted'
                ? "The user aborted this change before it was applied; nothing was changed. Don't retry it unless they ask."
              : decision.reason === 'cancelled'
                ? 'The user stopped this turn; nothing was changed.'
                : `The user rejected this change; nothing was changed.${decision.note ? ` Their note: ${quoteText(decision.note, 500)}` : ''} Don't retry the same change unless they ask.`;
          recordResolution(decision.reason === 'aborted' ? 'aborted' : 'rejected', decision.reason === 'user' ? (decision.note ?? 'rejected') : (decision.reason ?? 'rejected'), prepared.targetUuids);
          return { text: why, sentUuids: [], hiddenCount: 0 };
        }
        try {
          if (decision.signal?.aborted) throw new AbortedApply(0, 1);
          // A card can wait while you switch graphs, and it was made for the graph it came from.
          await deps.ensureGraph();
          if (deps.graph !== graph) throw new Error(`Logseq is on another graph now, so nothing was changed in "${graph}".`);
          const applyResult = await prepared.apply({
            ...(decision.signal ? { signal: decision.signal } : {}),
            progress: (completedCount, totalCount) => toolContext.progress?.(approvalView as ApprovalView, completedCount, totalCount),
          });
          if (applyResult.created?.length && toolContext.chatId && deps.own) await deps.own.add(toolContext.chatId, applyResult.created);
          recordResolution('applied', applyResult.short, applyResult.targetUuids);
          return { text: `Applied: ${applyResult.summary}`, sentUuids: [], hiddenCount: 0 };
        } catch (caughtError) {
          if (caughtError instanceof AbortedApply) {
            const detail = caughtError.done === 0 ? 'nothing applied' : `${caughtError.done} of ${caughtError.total} applied`;
            recordResolution('aborted', detail, prepared.targetUuids);
            const changes = toolName === 'update_blocks' ? 'edits' : DELETIONS.has(toolName) ? 'deletions' : 'changes';
            return {
              text: `The user aborted this change: ${caughtError.done === 0 ? 'nothing was changed' : `${caughtError.done} of ${caughtError.total} ${changes} had been applied, the rest were not`}. Don't retry it unless they ask.`,
              sentUuids: [],
              hiddenCount: 0,
            };
          }
          const errorMessage = (caughtError as Error).message;
          recordResolution('failed', errorMessage, prepared.targetUuids);
          return { text: `Logseq refused the change: ${errorMessage}`, sentUuids: [], hiddenCount: 0 };
        }
      } finally {
        await prepared.cleanup?.();
      }
    };

  const insertBlocks: ToolDef = {
    name: 'insert_blocks',
    kind: 'write',
    description:
      'Propose adding blocks to the graph. The user sees a preview and must approve it. Give either "page" (adds at the end of that page, or at the start with position "first-child") ' +
      'or "parent_uuid" (adds as children of that block, or right after it with position "after"). "markdown" is a Logseq outline: "- block" lines, two spaces per level for children.',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'string', description: 'Title of an existing page' },
        parent_uuid: { type: 'string', description: 'Block uuid ([id:...] from a read)' },
        position: { type: 'string', enum: ['last-child', 'first-child', 'after'] },
        markdown: { type: 'string', description: 'Outline, e.g. "- Summary\\n  - point one"' },
      },
      required: ['markdown'],
      additionalProperties: false,
    },
    label: (toolArguments) => `proposing new blocks${toolArguments.page ? ` on "${String(toolArguments.page).slice(0, 40)}"` : ''}`,
    run: withApproval('insert_blocks', async (toolArguments, toolContext, graph) => {
      const page = argString(toolArguments, 'page', { required: false, max: 300 });
      const parentUuid = argString(toolArguments, 'parent_uuid', { required: false, max: 64 });
      const position = argString(toolArguments, 'position', { required: false, max: 20 }) ?? 'last-child';
      if ((page === undefined) === (parentUuid === undefined)) throw new ToolInputError('give exactly one of "page" or "parent_uuid"');
      if (!['last-child', 'first-child', 'after'].includes(position)) throw new ToolInputError('"position" must be last-child, first-child or after');
      if (position === 'after' && !parentUuid) throw new ToolInputError('"after" needs "parent_uuid"');
      const { markdown, blocks } = normalizeOutline(argString(toolArguments, 'markdown', { required: true, max: MAX_OUTLINE_CHARACTERS }) as string);
      refuseTags(markdown);
      const warnings = await checkContent(markdown, toolContext);

      let target: string;
      let title: string;
      let targetUuids: string[];
      const options: Record<string, string | boolean> = { pos: position === 'after' ? 'sibling' : position };
      const applyAiTag = (): void => {
        options['update-tags'] = tagsEdn([aiTag]);
      };
      if (page !== undefined) {
        const pageNode = await visiblePage(page, toolContext);
        if (!underAiTag([pageNode])) applyAiTag();
        options['target-page'] = pageNode.title;
        target = `page "${pageNode.title}", ${position === 'first-child' ? 'at the top' : 'at the end'}`;
        title = `Add ${blocks} block${blocks === 1 ? '' : 's'} to "${pageNode.title}"`;
        targetUuids = pageNode.uuid ? [pageNode.uuid] : [];
      } else {
        const { node, chain } = await visibleBlock(parentUuid as string, toolContext);
        options['target-uuid'] = (node.uuid as string).toLowerCase();
        // New children of an AI-tagged block don't need their own tag; siblings check the parent chain.
        if (!underAiTag(position === 'after' ? chain : [node, ...chain])) applyAiTag();
        const targetPosition = position === 'after' ? 'after' : position === 'first-child' ? 'as first children of' : 'under';
        target = `${targetPosition} ${quoteText(node.title)} on page "${chain.at(-1)?.title ?? '?'}"`;
        title = `Add ${blocks} block${blocks === 1 ? '' : 's'} ${targetPosition === 'under' ? 'under a block' : targetPosition === 'after' ? 'after a block' : 'into a block'}`;
        targetUuids = node.uuid ? [node.uuid] : [];
      }

      // The turn prefix lets chat deletion remove a file left behind by a crash, without touching
      // another chat's pending write. A non-chat caller gets an isolated generated prefix.
      const turnIdentifier = toolContext.turnId && isUuid(toolContext.turnId) ? toolContext.turnId.toLowerCase() : randomUUID();
      const blocksFile = join(deps.runDir, `blocks-${turnIdentifier}-${randomUUID()}.md`);
      await writeFile(blocksFile, markdown + '\n', { mode: 0o600 });
      const cleanup = (): Promise<void> => unlink(blocksFile).catch(() => undefined);
      try {
        const request = { command: ['upsert', 'block'], graph, options: { ...options, 'blocks-file': blocksFile } };
        const previewResult = await run({ ...request, options: { ...request.options, 'dry-run': true } });
        if (!previewResult.ok) throw new ToolInputError(`Logseq rejected the preview: ${cliMessage(previewResult)}`);
        const createdPageTitles = (previewResult.json as { data?: Record<string, unknown> } | null)?.data?.['would-create-pages'];
        if (Array.isArray(createdPageTitles) && createdPageTitles.length > 0) warnings.push(`Will create new page(s): ${createdPageTitles.map(String).join(', ')}`);
        return {
          approval: { tool: 'insert_blocks', title, target, body: { kind: 'blocks', text: markdown }, warnings },
          targetUuids,
          cleanup,
          apply: async () => {
            const cliResult = await run(request);
            if (!cliResult.ok) throw new Error(cliMessage(cliResult));
            const uuids = await uuidsOf(resultIds(cliResult.json));
            return {
              summary: `added ${blocks} block(s)${uuids.length ? `: ${uuids.map((uuid) => `[id:${uuid}]`).join(', ')}` : ''}`,
              short: `added ${blocks} block${blocks === 1 ? '' : 's'}`,
              targetUuids: [...targetUuids, ...uuids],
              created: uuids,
            };
          },
        };
      } catch (caughtError) {
        await cleanup();
        throw caughtError;
      }
    }),
  };

  const updateBlocks: ToolDef = {
    name: 'update_blocks',
    kind: 'write',
    description:
      'Propose changing one or more blocks (not their children): new text, tags to add or remove, and properties to set or remove ' +
      '(e.g. translate several lines, drop a tag, set priority or a deadline, mark a task done with status). ' +
      'Tags show at the end of block lines as #tag. Only existing properties can be set; list_properties shows names, types and choices. ' +
      'Put all related edits in ONE call (up to ' + MAX_BLOCK_EDITS + '). The user sees before/after for each.',
    inputSchema: {
      type: 'object',
      properties: {
        edits: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_BLOCK_EDITS,
          items: {
            type: 'object',
            properties: {
              uuid: { type: 'string' },
              content: { type: 'string', description: 'The complete new text of the block (omit to keep the text)' },
              add_tags: { type: 'array', items: { type: 'string' }, description: 'Existing tag names to add, without #' },
              remove_tags: { type: 'array', items: { type: 'string' }, description: 'Tag names to remove, without #' },
              set_properties: {
                type: 'object',
                description:
                  'Property name → new value, e.g. {"priority": "High", "deadline": "2026-11-05 14:00", "rating": 4, "done": true, "project": "[[Alpha]]", "status": "Done"}. ' +
                  'Several-value properties take a list: the complete new list. Replaces the current value.',
              },
              remove_properties: { type: 'array', items: { type: 'string' }, description: 'Property names to remove from the block' },
            },
            required: ['uuid'],
            additionalProperties: false,
          },
        },
      },
      required: ['edits'],
      additionalProperties: false,
    },
    label: (toolArguments) => (Array.isArray(toolArguments.edits) && toolArguments.edits.length > 1 ? `proposing ${toolArguments.edits.length} edits` : 'proposing an edit'),
    run: withApproval('update_blocks', async (toolArguments, toolContext, graph) => {
      const rawEdits = toolArguments.edits;
      if (!Array.isArray(rawEdits) || rawEdits.length === 0) throw new ToolInputError('"edits" must be a non-empty list of {uuid, content?, add_tags?, remove_tags?, set_properties?, remove_properties?}');
      if (rawEdits.length > MAX_BLOCK_EDITS) throw new ToolInputError(`at most ${MAX_BLOCK_EDITS} edits per call`);
      const tagList = (value: unknown, fieldName: string, action: 'add' | 'remove'): string[] => {
        if (value === undefined || value === null) return [];
        if (!Array.isArray(value) || value.length > 20) throw new ToolInputError(`"${fieldName}" must be a list of tag names`);
        return value.map((tagValue) => {
          const name = String(tagValue).trim().replace(/^#/, '').replace(/^\[\[(.*)\]\]$/, '$1');
          if (!TAG_NAME_RE.test(name)) throw new ToolInputError(`invalid tag name in "${fieldName}": ${String(tagValue).slice(0, 40)}`);
          const permission = deps.policy.tagWrite(name);
          if (permission === 'blocked' || (permission === 'add-only' && action === 'remove')) {
            throw new ToolInputError(`#${name} is one of the user's privacy tags. It can${permission === 'add-only' ? ' only be added' : ' only be changed by the user'}.`);
          }
          return name;
        });
      };
      const graphProperties = await deps.reader.properties();
      const propertyFor = (propertyName: string): PropertyInfo => {
        if (typeof propertyName !== 'string' || propertyName.trim() === '' || propertyName.length > 200) throw new ToolInputError('property names must be non-empty strings');
        const propertyInfo = resolveProperty(graphProperties, propertyName);
        if (!propertyInfo) throw new ToolInputError(`There is no property "${propertyName}". Only existing properties can be used (list_properties shows them); the user can create new ones.`);
        if (deps.policy.isProtectedProperty(propertyInfo.title)) throw new ToolInputError(`"${propertyInfo.title}" is one of the user's privacy settings; only the user may change it.`);
        if (!canSet(propertyInfo)) {
          const reason = !SETTABLE_TYPES.has(propertyInfo.type ?? '')
            ? `its type (${propertyInfo.type ?? 'unknown'}) can't be set here`
            : /publish/u.test(propertyInfo.ident)
              ? 'it is a publishing setting, which can put pages on the web'
              : "it is one of Logseq's own settings that the AI may not change";
          throw new ToolInputError(`"${propertyInfo.title}" can't be changed by the AI: ${reason}.`);
        }
        return propertyInfo;
      };
      /** One value → EDN for --update-properties, plus how the card shows it. */
      const convertPropertyValue = async (propertyInfo: PropertyInfo, rawValue: unknown, warnings: string[]): Promise<{ edn: string; shown: string }> => {
        const invalidValue = (expectedDescription: string): ToolInputError => new ToolInputError(`"${propertyInfo.title}" needs ${expectedDescription} (got ${JSON.stringify(rawValue)?.slice(0, 60)})`);
        if (propertyInfo.choices.length > 0) {
          const normalizedChoice = typeof rawValue === 'string' || typeof rawValue === 'number' ? String(rawValue).trim().toLowerCase() : '';
          const matchingChoice = propertyInfo.choices.find((choice) => choice.title.toLowerCase() === normalizedChoice);
          if (!matchingChoice) throw invalidValue(`one of: ${propertyInfo.choices.map((choice) => choice.title).join(', ')}`);
          // A fixed choice is an existing entity: pass its id (numbers pass the number itself).
          return { edn: propertyInfo.type === 'number' ? String(Number(matchingChoice.title)) : String(matchingChoice.id), shown: matchingChoice.title };
        }
        switch (propertyInfo.type) {
          case 'default':
          case 'url': {
            if (typeof rawValue !== 'string' && typeof rawValue !== 'number') throw invalidValue('text');
            const text = String(rawValue).replace(/\s*\n\s*/g, ' ').trim();
            if (text === '' || text.length > 2000) throw invalidValue('1 to 2000 characters of text');
            if (propertyInfo.type === 'url' && !/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(text)) throw invalidValue('a web address like https://example.com');
            for (const warning of await checkContent(text, toolContext)) if (!warnings.includes(warning)) warnings.push(warning);
            for (const pageTitle of await newPagesIn(text)) if (!warnings.includes(`Will create new page: ${pageTitle}`)) warnings.push(`Will create new page: ${pageTitle}`);
            return { edn: ednString(text), shown: text };
          }
          case 'number': {
            const numericValue = typeof rawValue === 'number' ? rawValue : typeof rawValue === 'string' && rawValue.trim() !== '' ? Number(rawValue.trim()) : Number.NaN;
            if (!Number.isFinite(numericValue) || Math.abs(numericValue) > 1e15) throw invalidValue('a number');
            return { edn: String(numericValue), shown: String(numericValue) };
          }
          case 'checkbox': {
            const booleanValue = rawValue === true || rawValue === 'true' ? true : rawValue === false || rawValue === 'false' ? false : null;
            if (booleanValue === null) throw invalidValue('true or false');
            return { edn: String(booleanValue), shown: String(booleanValue) };
          }
          case 'datetime': {
            const milliseconds = typeof rawValue === 'string' ? parseDateTime(rawValue) : null;
            if (milliseconds === null) throw invalidValue('a date like 2026-11-05 or 2026-11-05 14:30');
            return { edn: String(milliseconds), shown: formatDateTime(milliseconds) };
          }
          case 'date': {
            const journalDay = typeof rawValue === 'string' ? parseDay(rawValue.trim().replace(/^\[\[(.*)\]\]$/, '$1')) : null;
            if (journalDay === null) throw invalidValue('a date like 2026-11-05');
            const journalPage = await deps.reader.journalByDay(journalDay);
            if (!journalPage || !visibleTo(deps.policy.evaluate({ node: journalPage, chain: [] }).visibility, toolContext.locality)) {
              throw new ToolInputError(`There's no journal page for ${formatJournalDay(journalDay)} yet. "${propertyInfo.title}" can only point at an existing journal day (the user can open that day in Logseq once).`);
            }
            return { edn: String(journalPage.id), shown: formatJournalDay(journalDay) };
          }
          case 'node': {
            if (typeof rawValue !== 'string') throw invalidValue('a page title or ((block uuid))');
            const text = rawValue.trim();
            const blockRef = /^\(\(([^)]+)\)\)$/.exec(text)?.[1] ?? (isUuid(text) ? text : null);
            if (blockRef !== null) {
              const { node } = await visibleBlock(blockRef, toolContext);
              return { edn: String(node.id), shown: `((${node.uuid})) ${quoteText(node.title, 40)}` };
            }
            const title = text.replace(/^#/, '').replace(/^\[\[(.*)\]\]$/, '$1').trim();
            if (title === '') throw invalidValue('a page title or ((block uuid))');
            const page = await visiblePage(title, toolContext);
            return { edn: String(page.id), shown: `[[${page.title}]]` };
          }
          default:
            throw invalidValue('a value type the AI can set');
        }
      };
      /** How many values of this entry link to things the AI can't see (they'd be replaced unseen). */
      const unseenValues = async (propertyEntry: PropEntry): Promise<number> => {
        const referencedIds = [...new Set(propertyEntry.values.flatMap((propertyValue) => [...(propertyValue.target ? [propertyValue.target.id] : []), ...propertyValue.refs.map((reference) => reference.id)]))];
        if (referencedIds.length === 0) return 0;
        const nodesById = new Map((await deps.reader.byIds(referencedIds)).map((node) => [node.id, node]));
        const hiddenIds = new Set(referencedIds.filter((id) => {
          const node = nodesById.get(id);
          return !node || !visibleTo(deps.policy.evaluate({ node, chain: chainOf(node) }).visibility, toolContext.locality);
        }));
        return propertyEntry.values.filter((propertyValue) => (propertyValue.target && hiddenIds.has(propertyValue.target.id)) || propertyValue.refs.some((reference) => hiddenIds.has(reference.id))).length;
      };

      type PropSet = { info: PropertyInfo; edn: string; shown: string };
      type BlockEdit = {
        node: GNode;
        page: string;
        content: string | null;
        add: string[];
        remove: string[];
        set: PropSet[];
        unset: PropertyInfo[];
        /** Properties to clear before setting, so a set replaces instead of adding a second value. */
        clearFirst: string[];
        status: { title: string; token: string } | null;
        /** A new restrictive mark is safe; an existing mark remains user-only. */
        access: 'local-only' | 'none' | null;
      };
      const blockEdits: BlockEdit[] = [];
      const warnings: string[] = [];
      const seenEditUuids = new Set<string>();
      const tagExistsByName = new Map<string, boolean>();
      let droppedHiddenLinkCount = 0;
      for (const rawEdit of rawEdits as unknown[]) {
        if (rawEdit === null || typeof rawEdit !== 'object' || Array.isArray(rawEdit)) throw new ToolInputError('each edit must be an object with "uuid"');
        const editArguments = rawEdit as Record<string, unknown>;
        const uuid = (argString(editArguments, 'uuid', { required: true, max: 64 }) as string).toLowerCase();
        if (seenEditUuids.has(uuid)) throw new ToolInputError(`block ${uuid} is edited twice`);
        seenEditUuids.add(uuid);
        const rawContent = argString(editArguments, 'content', { required: false, max: 20_000 });
        const content = rawContent === undefined ? null : rawContent.replace(/\r\n?/g, '\n').trim();
        if (content === '') throw new ToolInputError('an edit has empty "content" (use remove_blocks to delete a block)');
        const add = tagList(editArguments.add_tags, 'add_tags', 'add');
        const remove = tagList(editArguments.remove_tags, 'remove_tags', 'remove');
        const rawPropertiesToSet = editArguments.set_properties;
        if (rawPropertiesToSet !== undefined && rawPropertiesToSet !== null && (typeof rawPropertiesToSet !== 'object' || Array.isArray(rawPropertiesToSet))) {
          throw new ToolInputError('"set_properties" must be an object like {"priority": "High"}');
        }
        const propertiesToSet = Object.entries((rawPropertiesToSet ?? {}) as Record<string, unknown>);
        if (propertiesToSet.length > 20) throw new ToolInputError('at most 20 properties per edit');
        const rawPropertiesToRemove = editArguments.remove_properties;
        if (rawPropertiesToRemove !== undefined && rawPropertiesToRemove !== null && (!Array.isArray(rawPropertiesToRemove) || rawPropertiesToRemove.length > 20)) throw new ToolInputError('"remove_properties" must be a list of property names');
        const { node, chain } = await visibleBlock(uuid, toolContext);

        const propertyUpdates: PropSet[] = [];
        let statusUpdate: BlockEdit['status'] = null;
        let accessLevel: BlockEdit['access'] = null;
        for (const [propertyName, value] of propertiesToSet) {
          if (propertyName.trim().replace(/::$/, '').toLowerCase() === ACCESS_PROPERTY) {
            if (accessLevel !== null || node.props.has(ACCESS_PROPERTY)) throw new ToolInputError('ai-access can only be added once to a block that does not already have it. The user must change or remove an existing mark.');
            if (value !== 'local-only' && value !== 'none') throw new ToolInputError('ai-access is one of the user\'s privacy settings. It can only be added as "local-only" or "none".');
            accessLevel = value;
            continue;
          }
          const propertyInfo = propertyFor(propertyName);
          if (propertyUpdates.some((propertyUpdate) => propertyUpdate.info.ident === propertyInfo.ident) || (statusUpdate && propertyInfo.ident === STATUS_IDENT)) throw new ToolInputError(`"${propertyInfo.title}" is set twice in one edit`);
          const propertyValues = Array.isArray(value) ? value : [value];
          if (propertyValues.length === 0) throw new ToolInputError(`"${propertyInfo.title}": to clear it, use remove_properties`);
          if (!propertyInfo.many && propertyValues.length > 1) throw new ToolInputError(`"${propertyInfo.title}" takes one value`);
          if (propertyValues.length > 50) throw new ToolInputError(`"${propertyInfo.title}": at most 50 values`);
          const convertedValues: { edn: string; shown: string }[] = [];
          for (const rawPropertyValue of propertyValues) {
            const convertedValue = await convertPropertyValue(propertyInfo, rawPropertyValue, warnings);
            if (!convertedValues.some((existingValue) => existingValue.edn === convertedValue.edn)) convertedValues.push(convertedValue);
          }
          if (propertyInfo.ident === STATUS_IDENT) {
            // Status goes through `upsert task`, which also makes the block a task.
            const statusTitle = (convertedValues[0] as { shown: string }).shown;
            statusUpdate = { title: statusTitle, token: statusTitle.toLowerCase().replace(/[ _]+/g, '-') };
            continue;
          }
          propertyUpdates.push({ info: propertyInfo, edn: propertyInfo.many ? `[${convertedValues.map((convertedValue) => convertedValue.edn).join(' ')}]` : (convertedValues[0] as { edn: string }).edn, shown: convertedValues.map((convertedValue) => convertedValue.shown).join(', ') });
        }
        const propertiesToRemove: PropertyInfo[] = [];
        for (const propertyName of (rawPropertiesToRemove ?? []) as unknown[]) {
          if (String(propertyName).trim().replace(/::$/, '').toLowerCase() === ACCESS_PROPERTY) {
            throw new ToolInputError('ai-access is one of the user\'s privacy settings. It can only be added as a restrictive mark; only the user can remove it.');
          }
          const propertyInfo = propertyFor(String(propertyName));
          if (propertyInfo.ident === STATUS_IDENT) throw new ToolInputError('A task keeps a status; set a different one instead (e.g. "Canceled").');
          if (propertyUpdates.some((propertyUpdate) => propertyUpdate.info.ident === propertyInfo.ident)) throw new ToolInputError(`"${propertyInfo.title}" is both set and removed`);
          if (node.properties.some((property) => property.info.ident === propertyInfo.ident) && !propertiesToRemove.includes(propertyInfo)) propertiesToRemove.push(propertyInfo);
        }
        const propertyIdentifiersToClear = propertyUpdates.filter((propertyUpdate) => node.properties.some((property) => property.info.ident === propertyUpdate.info.ident)).map((propertyUpdate) => propertyUpdate.info.ident);
        for (const propertyIdentifier of [...propertyIdentifiersToClear, ...propertiesToRemove.map((property) => property.ident)]) {
          const propertyEntry = node.properties.find((property) => property.info.ident === propertyIdentifier) as PropEntry;
          const hiddenValueCount = await unseenValues(propertyEntry);
          if (hiddenValueCount > 0) warnings.push(`Replaces ${hiddenValueCount} value(s) of "${propertyEntry.info.title}" that the AI can't see.`);
        }
        if (content === null && add.length === 0 && remove.length === 0 && propertyUpdates.length === 0 && propertiesToRemove.length === 0 && statusUpdate === null && accessLevel === null) {
          throw new ToolInputError(`edit for ${uuid} changes nothing (give content, tags or properties; the block may not have the properties to remove)`);
        }
        for (const tagName of add) {
          if (!tagExistsByName.has(tagName.toLowerCase())) tagExistsByName.set(tagName.toLowerCase(), await tagExists(graph, tagName));
          if (!tagExistsByName.get(tagName.toLowerCase())) throw new ToolInputError(`the tag "${tagName}" doesn't exist; only existing tags can be added (create_tag makes a new one first)`);
        }
        if (content !== null) {
          // Dropping #private (or another tag your rules use) from the text would remove the tag.
          for (const tag of node.tags) {
            if (deps.policy.isProtectedTag(tag.title) && mentionsTag(node.title, tag.title) && !mentionsTag(content, tag.title)) {
              throw new ToolInputError(`The new text drops #${tag.title}, one of the user's privacy tags; only the user may remove it. Keep it in the text.`);
            }
          }
          refuseTags(content, [...node.tags.map((tag) => tag.title), ...tagsIn(node.title)]);
          for (const warning of await checkContent(content, toolContext)) if (!warnings.includes(warning)) warnings.push(warning);
          // Links the AI couldn't see (shown to it as [hidden]) that the new text would drop.
          const referencedNodes = await deps.reader.byIds(node.refs.map((reference) => reference.id));
          const hiddenReferencedNodes = referencedNodes.filter((referencedNode) => !visibleTo(deps.policy.evaluate({ node: referencedNode, chain: chainOf(referencedNode) }).visibility, toolContext.locality));
          droppedHiddenLinkCount += hiddenReferencedNodes.filter((referencedNode) => !content.includes(referencedNode.title) && !(referencedNode.uuid && content.includes(referencedNode.uuid))).length;
          for (const pageTitle of await newPagesIn(content)) if (!warnings.includes(`Will create new page: ${pageTitle}`)) warnings.push(`Will create new page: ${pageTitle}`);
          // A text edit marks the block as AI-written, unless it already sits under an AI-tagged block.
          if (!underAiTag([node, ...chain]) && !add.some((tagName) => tagName.toLowerCase() === aiTag.toLowerCase())) add.push(aiTag);
        }
        blockEdits.push({ node, page: chain.at(-1)?.title ?? '?', content, add, remove, set: propertyUpdates, unset: propertiesToRemove, clearFirst: propertyIdentifiersToClear, status: statusUpdate, access: accessLevel });
      }
      if (droppedHiddenLinkCount > 0) warnings.push(`These blocks link to ${droppedHiddenLinkCount} thing(s) the AI can't see; the new text removes ${droppedHiddenLinkCount === 1 ? 'that link' : 'those links'}.`);
      const affectedPages = [...new Set(blockEdits.map((blockEdit) => blockEdit.page))];
      const editCount = blockEdits.length;
      const editedUuids = blockEdits.map((blockEdit) => (blockEdit.node.uuid as string).toLowerCase());
      const formatTaggedText = (text: string, tags: string[]): string => text + (tags.length ? ` ${tags.map((tag) => (/\s/.test(tag) ? `#[[${tag}]]` : `#${tag}`)).join(' ')}` : '');
      const userTags = (node: GNode): string[] => node.tags.filter((tag) => !tag.ident?.startsWith('logseq.class/')).map((tag) => tag.title);
      const diffs = blockEdits.map((blockEdit) => {
        const previousTags = userTags(blockEdit.node);
        const removedTags = new Set(blockEdit.remove.map((tag) => tag.toLowerCase()));
        const nextTags = [...previousTags.filter((tag) => !removedTags.has(tag.toLowerCase())), ...blockEdit.add.filter((tag) => !previousTags.some((previousTag) => previousTag.toLowerCase() === tag.toLowerCase()))];
        // Only the properties this edit touches, as "name:: value" lines under the text.
        const touchedPropertyIdentifiers = [...blockEdit.set.map((propertyUpdate) => propertyUpdate.info.ident), ...blockEdit.unset.map((property) => property.ident)];
        const beforeProperties = blockEdit.node.properties.filter((property) => touchedPropertyIdentifiers.includes(property.info.ident)).map((property) => `${property.info.title}:: ${cardValue(property)}`);
        const afterProperties = [...blockEdit.set.map((propertyUpdate) => `${propertyUpdate.info.title}:: ${propertyUpdate.shown}`), ...(blockEdit.access === null ? [] : [`${ACCESS_PROPERTY}:: ${blockEdit.access}`])];
        if (blockEdit.status) {
          if (blockEdit.node.status) beforeProperties.unshift(`status:: ${blockEdit.node.status}`);
          afterProperties.unshift(`status:: ${blockEdit.status.title}`);
        }
        const joinWithProperties = (heading: string, propertyLines: string[]): string => [heading, ...propertyLines].join('\n');
        return { before: joinWithProperties(formatTaggedText(blockEdit.node.title, previousTags), beforeProperties), after: joinWithProperties(formatTaggedText(blockEdit.content ?? blockEdit.node.title, nextTags), afterProperties) };
      });
      const changesText = blockEdits.some((blockEdit) => blockEdit.content !== null);
      const changesProperties = blockEdits.some((blockEdit) => blockEdit.set.length > 0 || blockEdit.unset.length > 0 || blockEdit.status !== null || blockEdit.access !== null);
      const changesTags = blockEdits.some((blockEdit) => blockEdit.add.length > 0 || blockEdit.remove.length > 0);
      const changeDescription = changesProperties && changesTags ? 'tags and properties' : changesProperties ? 'properties' : 'tags';
      const title = changesText ? (editCount === 1 ? 'Edit a block' : `Edit ${editCount} blocks`) : editCount === 1 ? `Change ${changeDescription} on a block` : `Change ${changeDescription} on ${editCount} blocks`;
      return {
        approval: {
          tool: 'update_blocks',
          title,
          target: editCount === 1 ? `${quoteText(blockEdits[0]?.node.title ?? '')} on page "${affectedPages[0]}"` : affectedPages.length === 1 ? `on page "${affectedPages[0]}"` : `on ${affectedPages.length} pages`,
          body: { kind: 'diffs', items: diffs },
          warnings,
        },
        targetUuids: editedUuids,
        ownTargets: editedUuids,
        apply: async ({ signal, progress }) => {
          let doneCount = 0;
          for (const blockEdit of blockEdits) {
            if (signal?.aborted) throw new AbortedApply(doneCount, editCount);
            const uuid = (blockEdit.node.uuid as string).toLowerCase();
            const options: Record<string, string> = { uuid };
            if (blockEdit.content !== null) options.content = blockEdit.content;
            if (blockEdit.add.length) options['update-tags'] = tagsEdn(blockEdit.add);
            if (blockEdit.remove.length) options['remove-tags'] = tagsEdn(blockEdit.remove);
            // The CLI removes before it sets, so clearing first makes a set replace the old value.
            const propertyIdentifiersToClear = [...new Set([...blockEdit.clearFirst, ...blockEdit.unset.map((property) => property.ident)])];
            if (propertyIdentifiersToClear.length) options['remove-properties'] = `[${propertyIdentifiersToClear.map(ednKeyword).join(' ')}]`;
            const propertyEntries = [...blockEdit.set.map((propertyUpdate) => `${ednKeyword(propertyUpdate.info.ident)} ${propertyUpdate.edn}`)];
            if (blockEdit.access !== null) propertyEntries.push((await accessEdn(graph, blockEdit.access)).slice(1, -1));
            if (propertyEntries.length) options['update-properties'] = `{${propertyEntries.join(' ')}}`;
            if (Object.keys(options).length > 1) {
              const cliResult = await run({ command: ['upsert', 'block'], graph, options });
              if (!cliResult.ok) throw new Error(`${doneCount} of ${editCount} edits applied, then: ${cliMessage(cliResult)}`);
            }
            if (blockEdit.status) {
              const cliResult = await run({ command: ['upsert', 'task'], graph, options: { uuid, status: blockEdit.status.token } });
              if (!cliResult.ok) throw new Error(`${doneCount} of ${editCount} edits applied, then (status): ${cliMessage(cliResult)}`);
            }
            doneCount += 1;
            progress?.(doneCount, editCount);
          }
          return { summary: `edited ${editCount} block(s): ${editedUuids.map((uuid) => `[id:${uuid}]`).join(', ')}`, short: `edited ${editCount} block${editCount === 1 ? '' : 's'}`, targetUuids: editedUuids };
        },
      };
    }),
  };

  const createTask: ToolDef = {
    name: 'create_task',
    kind: 'write',
    description: 'Propose a new task (#Task) on a page or under a block. The user must approve it.',
    inputSchema: {
      type: 'object',
      properties: {
        content: { type: 'string' },
        page: { type: 'string', description: 'Title of an existing page' },
        parent_uuid: { type: 'string', description: 'Block uuid to put the task under' },
        status: { type: 'string', description: 'todo (default), doing, done, ...' },
      },
      required: ['content'],
      additionalProperties: false,
    },
    label: () => 'proposing a task',
    run: withApproval('create_task', async (toolArguments, toolContext, graph) => {
      const content = (argString(toolArguments, 'content', { required: true, max: 5000 }) as string).replace(/\s*\n\s*/g, ' ').trim();
      const page = argString(toolArguments, 'page', { required: false, max: 300 });
      const parentUuid = argString(toolArguments, 'parent_uuid', { required: false, max: 64 });
      const status = (argString(toolArguments, 'status', { required: false, max: 30 }) ?? 'todo').toLowerCase();
      if (!/^[a-z-]+$/.test(status)) throw new ToolInputError('"status" must be a word like todo');
      if ((page === undefined) === (parentUuid === undefined)) throw new ToolInputError('give exactly one of "page" or "parent_uuid"');
      refuseTags(content);
      const warnings = await checkContent(content, toolContext);
      for (const pageTitle of await newPagesIn(content)) warnings.push(`Will create new page: ${pageTitle}`);
      const options: Record<string, string> = { content, status };
      let target: string;
      let targetUuids: string[];
      let needsTag: boolean;
      if (page !== undefined) {
        const pageNode = await visiblePage(page, toolContext);
        options['target-page'] = pageNode.title;
        target = `page "${pageNode.title}", at the end`;
        targetUuids = pageNode.uuid ? [pageNode.uuid] : [];
        needsTag = !underAiTag([pageNode]);
      } else {
        const { node, chain } = await visibleBlock(parentUuid as string, toolContext);
        options['target-uuid'] = (node.uuid as string).toLowerCase();
        target = `under ${quoteText(node.title)} on page "${chain.at(-1)?.title ?? '?'}"`;
        targetUuids = node.uuid ? [node.uuid] : [];
        needsTag = !underAiTag([node, ...chain]);
      }
      return {
        approval: { tool: 'create_task', title: 'Add a task', target, body: { kind: 'text', text: `[${status}] ${content}` }, warnings },
        targetUuids,
        apply: async () => {
          const cliResult = await run({ command: ['upsert', 'task'], graph, options });
          if (!cliResult.ok) throw new Error(cliMessage(cliResult));
          const ids = resultIds(cliResult.json);
          // `upsert task` has no --update-tags, so tag the new task in a second, equally approved step.
          for (const id of needsTag ? ids : []) {
            const taggingResult = await run({ command: ['upsert', 'block'], graph, options: { id: String(id), 'update-tags': tagsEdn([aiTag]) } });
            if (!taggingResult.ok) throw new Error(`task created, but tagging it failed: ${cliMessage(taggingResult)}`);
          }
          const uuids = await uuidsOf(ids);
          return { summary: `created task${uuids.length ? ` [id:${uuids[0]}]` : ''}`, short: 'created a task', targetUuids: [...targetUuids, ...uuids], created: uuids };
        },
      };
    }),
  };

  const createPage: ToolDef = {
    name: 'create_page',
    kind: 'write',
    description: 'Propose a new, empty page. The user must approve it. Then use insert_blocks to fill it.',
    inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false },
    label: (toolArguments) => `proposing page "${String(toolArguments.title ?? '').slice(0, 40)}"`,
    run: withApproval('create_page', async (toolArguments, toolContext, graph) => {
      const title = (argString(toolArguments, 'title', { required: true, max: 200 }) as string).trim();
      if (title === '' || /[\n\r]/.test(title)) throw new ToolInputError('"title" must be one line');
      if (title.toLowerCase().includes(HIDDEN_MARK)) throw new ToolInputError(`the title contains "${HIDDEN_MARK}"`);
      const cannot = new ToolInputError(`A page named "${title}" can't be created (it may already exist).`);
      if (await deps.reader.pageByTitle(title)) throw cannot;
      // A new page must not land somewhere the user's rules hide (e.g. a denied namespace).
      const synthetic: GNode = {
        id: -1, uuid: null, title, name: title.toLowerCase(), ident: null, pageId: null, parentId: null, order: '',
        journalDay: null, status: null, tags: [], refs: [], props: new Map(), properties: [], createdAt: null, updatedAt: null,
        createdFromProperty: null, parent: null,
      };
      if (!visibleTo(deps.policy.evaluate({ node: synthetic, chain: [] }).visibility, toolContext.locality)) throw cannot;
      return {
        approval: { tool: 'create_page', title: 'Create a page', target: 'new page', body: { kind: 'text', text: title }, warnings: [] },
        targetUuids: [],
        apply: async () => {
          const cliResult = await run({ command: ['upsert', 'page'], graph, options: { page: title, 'update-tags': tagsEdn([aiTag]) } });
          if (!cliResult.ok) throw new Error(cliMessage(cliResult));
          const uuids = await uuidsOf(resultIds(cliResult.json));
          return { summary: `created page "${title}"`, short: `created page "${title}"`, targetUuids: uuids, created: uuids };
        },
      };
    }),
  };

  /**
   * Local models only. It can only tighten, and a note could ask for it, so no setting skips the
   * card, and it doesn't exist for @ai.
   */
  const markPage: LocalTool = {
    name: MARK_TOOL,
    kind: 'write',
    description:
      'Propose keeping a whole page away from cloud models, when the user asks for that. ' +
      '"private" adds #private and "local-only" sets ai-access:: local-only: only local models can read the page then. ' +
      '"none" sets ai-access:: none: no model can read it, you included. ' +
      'The user approves each one on a card, and only the user can undo it.',
    inputSchema: {
      type: 'object',
      properties: { page: { type: 'string', description: 'The title of the page' }, mark: { type: 'string', enum: ['private', 'local-only', 'none'] } },
      required: ['page', 'mark'],
      additionalProperties: false,
    },
    available: async () => true,
    label: (toolArguments) => `proposing to mark page "${String(toolArguments.page ?? '').slice(0, 40)}"`,
    run: withApproval(MARK_TOOL, async (toolArguments, toolContext, graph) => {
      if (toolContext.locality !== 'local') throw new ToolInputError('Only a local model can mark a page.');
      const { mark } = toolArguments;
      if (mark !== 'private' && mark !== 'local-only' && mark !== 'none') throw new ToolInputError('"mark" must be private, local-only or none');
      const page = await visiblePage((argString(toolArguments, 'page', { required: true, max: 200 }) as string).trim(), toolContext);
      const level = mark === 'private' ? deps.policy.tagLevel(PRIVATE_TAG) : mark === 'none' ? 'hidden' : 'local';
      if (level === null) throw new ToolInputError(`The user took #${PRIVATE_TAG} off their privacy rules, so it wouldn't protect anything. Use "local-only" instead.`);
      const alreadyMarked = mark === 'private' ? page.tags.some((tag) => tag.title.toLowerCase() === PRIVATE_TAG) : (page.props.get(ACCESS_PROPERTY) ?? []).some((propertyValue) => propertyValue.trim().toLowerCase() === mark);
      if (alreadyMarked) throw new ToolInputError(`The page "${page.title}" already has this mark.`);
      const shown = mark === 'private' ? `#${PRIVATE_TAG}` : `${ACCESS_PROPERTY}:: ${mark}`;
      const targets = page.uuid ? [page.uuid] : [];
      return {
        approval: {
          tool: MARK_TOOL,
          title: level === 'hidden' ? 'Hide a page from every model' : 'Keep a page away from cloud models',
          target: `page "${page.title}"`,
          body: { kind: 'text', text: shown },
          warnings: [level === 'hidden' ? 'No model will be able to read this page, including this one.' : 'Only local models will be able to read this page.', 'Only you can undo this, in Logseq.'],
          alwaysAsk: true,
        },
        targetUuids: targets,
        apply: async () => {
          if (mark === 'private') await createTag(graph, PRIVATE_TAG);
          const change = mark === 'private' ? { 'update-tags': tagsEdn([PRIVATE_TAG]) } : { 'update-properties': await accessEdn(graph, mark) };
          const cliResult = await run({ command: ['upsert', 'page'], graph, options: { id: String(page.id), ...change } });
          if (!cliResult.ok) throw new Error(cliMessage(cliResult));
          return { summary: `marked the page "${page.title}" with ${shown}`, short: `marked "${page.title}"`, targetUuids: targets };
        },
      };
    }),
  };

  const removeBlocks: ToolDef = {
    name: 'remove_blocks',
    kind: 'write',
    description:
      'Propose deleting one or more blocks, each with everything under it. Put all the blocks in ONE call. ' +
      'The user sees exactly what would be deleted and must approve it.',
    inputSchema: {
      type: 'object',
      properties: { uuids: { type: 'array', minItems: 1, maxItems: MAX_REMOVE, items: { type: 'string' } } },
      required: ['uuids'],
      additionalProperties: false,
    },
    label: () => 'proposing a deletion',
    run: withApproval('remove_blocks', async (toolArguments, toolContext, graph) => {
      if (!Array.isArray(toolArguments.uuids) || toolArguments.uuids.length === 0 || toolArguments.uuids.length > MAX_REMOVE) {
        throw new ToolInputError(`"uuids" must be a list of 1 to ${MAX_REMOVE} block ids`);
      }
      const requestedUuids = new Set(toolArguments.uuids.map((uuid) => String(uuid).toLowerCase()));
      const visibleEntries = await visibleBlocks([...requestedUuids], toolContext);
      // A block under another listed block goes with it, so it's deleted and counted once.
      const rootEntries = visibleEntries.filter(({ chain }) => !chain.some((ancestor) => ancestor.uuid && requestedUuids.has(ancestor.uuid.toLowerCase())));
      const rootsByPageId = new Map<number, typeof rootEntries>();
      for (const rootEntry of rootEntries) {
        const pageId = (rootEntry.chain.at(-1) as GNode).id;
        rootsByPageId.set(pageId, [...(rootsByPageId.get(pageId) ?? []), rootEntry]);
      }

      // The card shows you everything that would go, including blocks the AI can't see.
      const previewLines: string[] = [];
      const subtreeUuids: string[] = [];
      let totalBlockCount = 0;
      let hiddenBlockCount = 0;
      for (const rootGroup of rootsByPageId.values()) {
        const page = (rootGroup[0] as (typeof rootEntries)[number]).chain.at(-1) as GNode;
        const pageBlocks = (await deps.reader.pageBlocks(page.id)).filter((block) => block.createdFromProperty === null);
        const childrenByParentId = new Map<number, GNode[]>();
        for (const block of pageBlocks) if (block.parentId !== null) childrenByParentId.set(block.parentId, [...(childrenByParentId.get(block.parentId) ?? []), block]);
        for (const childList of childrenByParentId.values()) childList.sort((left, right) => (left.order < right.order ? -1 : left.order > right.order ? 1 : 0));
        // In page order, however the model listed them, so the card reads like the page.
        const traversalOrder = new Map<number, number>();
        const assignTraversalOrder = (parentId: number): void => {
          for (const child of childrenByParentId.get(parentId) ?? []) {
            traversalOrder.set(child.id, traversalOrder.size);
            assignTraversalOrder(child.id);
          }
        };
        assignTraversalOrder(page.id);
        rootGroup.sort((left, right) => (traversalOrder.get(left.node.id) ?? traversalOrder.size) - (traversalOrder.get(right.node.id) ?? traversalOrder.size));

        const collectSubtree = (parentId: number, ancestorChain: GNode[], depth: number): void => {
          for (const child of childrenByParentId.get(parentId) ?? []) {
            totalBlockCount += 1;
            if (child.uuid) subtreeUuids.push(child.uuid.toLowerCase());
            if (!visibleTo(deps.policy.evaluate({ node: child, chain: ancestorChain }).visibility, toolContext.locality)) hiddenBlockCount += 1;
            previewLines.push(`${'  '.repeat(depth)}- ${child.title}`);
            collectSubtree(child.id, [child, ...ancestorChain], depth + 1);
          }
        };
        if (rootsByPageId.size > 1) previewLines.push(`${page.title}:`);
        for (const { node, chain } of rootGroup) {
          totalBlockCount += 1;
          if (node.uuid) subtreeUuids.push(node.uuid.toLowerCase());
          previewLines.push(`- ${node.title}`);
          collectSubtree(node.id, [node, ...chain], 1);
        }
      }
      const warnings = hiddenBlockCount > 0 ? [`Also deletes ${hiddenBlockCount} block(s) that this AI can't see.`] : [];
      const rootUuids = rootEntries.map((rootEntry) => (rootEntry.node.uuid as string).toLowerCase());
      const targetDescription = rootsByPageId.size === 1 ? `on page "${((rootEntries[0] as (typeof rootEntries)[number]).chain.at(-1) as GNode).title}"` : `on ${rootsByPageId.size} pages`;
      return {
        approval: { tool: 'remove_blocks', title: `Delete ${totalBlockCount} block${totalBlockCount === 1 ? '' : 's'}`, target: targetDescription, body: { kind: 'remove', text: previewLines.join('\n') }, warnings },
        targetUuids: rootUuids,
        ownTargets: subtreeUuids,
        apply: async () => {
          // The CLI reports any id it's given as deleted, so a block that's gone has to be caught here.
          // Ids come fresh from the uuids the card was built from: a card can wait a long time.
          const liveNodes = await deps.reader.byUuids(rootUuids);
          if (liveNodes.length !== rootUuids.length) throw new Error(`${rootUuids.length - liveNodes.length} of these blocks are already gone, so nothing was deleted. Read the page again first.`);
          const cliResult = await run({ command: ['remove', 'block'], graph, options: { id: `[${liveNodes.map((node) => node.id).join(',')}]` } });
          if (!cliResult.ok) throw new Error(cliMessage(cliResult));
          return { summary: `deleted ${totalBlockCount} block(s)`, short: `deleted ${totalBlockCount} block${totalBlockCount === 1 ? '' : 's'}`, targetUuids: rootUuids };
        },
      };
    }),
  };

  const removePages: ToolDef = {
    name: 'remove_pages',
    kind: 'write',
    description:
      'Propose deleting one or more whole pages, including their blocks. Give page titles in one call. ' +
      'The user sees exactly what would be deleted and must approve it. Deleted pages go to Logseq\'s recycle bin, not permanent deletion.',
    inputSchema: {
      type: 'object',
      properties: { pages: { type: 'array', minItems: 1, maxItems: MAX_REMOVE, items: { type: 'string', maxLength: 200 } } },
      required: ['pages'],
      additionalProperties: false,
    },
    label: () => 'proposing page deletion',
    run: withApproval('remove_pages', async (toolArguments, toolContext, graph) => {
      const rawPageTitles = toolArguments.pages;
      if (!Array.isArray(rawPageTitles) || rawPageTitles.length === 0 || rawPageTitles.length > MAX_REMOVE) {
        throw new ToolInputError(`"pages" must be a list of 1 to ${MAX_REMOVE} page titles`);
      }

      // Resolve the titles now, so the card names a stable, visible page rather than trusting text
      // supplied by the model. A duplicate is one deletion, just as duplicate block ids are above.
      const pages: GNode[] = [];
      const seenPageIds = new Set<number>();
      for (const pageTitle of rawPageTitles) {
        if (typeof pageTitle !== 'string') throw new ToolInputError('each item in "pages" must be a page title');
        const title = pageTitle.trim();
        if (title === '') throw new ToolInputError('page titles must not be empty');
        if (pageTitle.length > 200) throw new ToolInputError('page titles must be at most 200 characters');
        if (pageTitle.includes('\0')) throw new ToolInputError('page titles must not contain a NUL byte');
        const page = await deps.reader.pageByTitle(title);
        // Hidden and missing stay indistinguishable, including at this destructive boundary.
        if (!page || !regularPage(page) || !visibleTo(deps.policy.evaluate({ node: page, chain: [] }).visibility, toolContext.locality)) {
          throw new ToolInputError(`No page named "${title}".`);
        }
        if (!seenPageIds.has(page.id)) {
          seenPageIds.add(page.id);
          pages.push(page);
        }
      }

      // The card belongs to the user, not the model, so it can show every block that will go.
      // Still count hidden descendants: that warning keeps an otherwise automatic delete reviewable.
      const previewLines: string[] = [];
      let totalBlocks = 0;
      let hiddenBlockCount = 0;
      for (const page of pages) {
        previewLines.push(`- ${page.title}`);
        const pageBlocks = (await deps.reader.pageBlocks(page.id)).filter((block) => block.createdFromProperty === null);
        const childrenByParentId = new Map<number, GNode[]>();
        for (const block of pageBlocks) if (block.parentId !== null) childrenByParentId.set(block.parentId, [...(childrenByParentId.get(block.parentId) ?? []), block]);
        for (const childList of childrenByParentId.values()) childList.sort((left, right) => (left.order < right.order ? -1 : left.order > right.order ? 1 : 0));
        const collectSubtree = (parentId: number, chain: GNode[], depth: number): void => {
          for (const block of childrenByParentId.get(parentId) ?? []) {
            totalBlocks += 1;
            if (!visibleTo(deps.policy.evaluate({ node: block, chain }).visibility, toolContext.locality)) hiddenBlockCount += 1;
            previewLines.push(`${'  '.repeat(depth)}- ${block.title}`);
            collectSubtree(block.id, [block, ...chain], depth + 1);
          }
        };
        collectSubtree(page.id, [page], 1);
      }
      const warnings = hiddenBlockCount > 0 ? [`Also deletes ${hiddenBlockCount} block(s) that this AI can't see.`] : [];
      const targetUuids = pages.map((page) => page.uuid?.toLowerCase()).filter((uuid): uuid is string => uuid !== null && uuid !== undefined);
      const count = pages.length;
      return {
        approval: {
          tool: 'remove_pages',
          title: `Delete ${count} page${count === 1 ? '' : 's'}`,
          target: count === 1 ? `page "${pages[0]?.title ?? ''}"` : `${count} pages`,
          body: { kind: 'remove', text: previewLines.join('\n') },
          warnings,
        },
        targetUuids,
        apply: async ({ signal, progress }) => {
          // A card can wait while pages are renamed, removed, or newly hidden. Check all targets
          // before changing any one of them, so an old card cannot hit a replacement page.
          const live = await Promise.all(
            pages.map(async (page) => {
              const current = await deps.reader.pageByTitle(page.title);
              return current && regularPage(current) && current.id === page.id && visibleTo(deps.policy.evaluate({ node: current, chain: [] }).visibility, toolContext.locality);
            }),
          );
          if (!live.every(Boolean)) throw new Error('One or more pages changed, are already gone, or are no longer visible, so nothing was deleted. Read the pages again first.');

          let deletedPageCount = 0;
          for (const page of pages) {
            if (signal?.aborted) throw new AbortedApply(deletedPageCount, count);
            // No --force: Logseq keeps this in its recycle bin.
            const cliResult = await run({ command: ['remove', 'page'], graph, options: { id: String(page.id) } });
            if (!cliResult.ok) throw new Error(`${deletedPageCount} of ${count} pages deleted, then: ${cliMessage(cliResult)}`);
            deletedPageCount += 1;
            progress?.(deletedPageCount, count);
          }
          return { summary: `deleted ${count} page${count === 1 ? '' : 's'}`, short: `deleted ${count} page${count === 1 ? '' : 's'}`, targetUuids };
        },
      };
    }),
  };

  const moveBlocks: ToolDef = {
    name: 'move_blocks',
    kind: 'write',
    description:
      'Propose moving existing visible blocks. Each move gives a block uuid and exactly one destination: page or parent_uuid. ' +
      'The bridge checks every moved descendant and refuses a destination that would loosen its privacy scope. The user always reviews the before/after card.',
    inputSchema: {
      type: 'object',
      properties: {
        moves: {
          type: 'array',
          minItems: 1,
          maxItems: 50,
          items: {
            type: 'object',
            properties: {
              uuid: { type: 'string', description: 'Visible block uuid' },
              page: { type: 'string', description: 'Destination page title' },
              parent_uuid: { type: 'string', description: 'Destination block uuid' },
              position: { type: 'string', enum: ['last-child', 'first-child', 'after'] },
            },
            required: ['uuid'],
            additionalProperties: false,
          },
        },
      },
      required: ['moves'],
      additionalProperties: false,
    },
    label: (toolArguments) => (Array.isArray(toolArguments.moves) && toolArguments.moves.length > 1 ? `proposing ${toolArguments.moves.length} block moves` : 'proposing a block move'),
    run: withApproval('move_blocks', async (toolArguments, toolContext, graph) => {
      if (!Array.isArray(toolArguments.moves) || toolArguments.moves.length === 0 || toolArguments.moves.length > 50) {
        throw new ToolInputError('"moves" must be a list of 1 to 50 moves');
      }
      const moveInputs: MoveInput[] = [];
      const sourceUuids = new Set<string>();
      for (const rawMove of toolArguments.moves) {
        if (rawMove === null || typeof rawMove !== 'object' || Array.isArray(rawMove)) throw new ToolInputError('each move must be an object');
        const moveArguments = rawMove as Record<string, unknown>;
        const uuid = (argString(moveArguments, 'uuid', { required: true, max: 64 }) as string).toLowerCase();
        if (!isUuid(uuid)) throw new ToolInputError('"uuid" must be a block uuid');
        if (sourceUuids.has(uuid)) throw new ToolInputError(`block ${uuid} is moved twice`);
        sourceUuids.add(uuid);
        const page = argString(moveArguments, 'page', { required: false, max: 300 });
        const parentUuid = argString(moveArguments, 'parent_uuid', { required: false, max: 64 })?.toLowerCase();
        if ((page === undefined) === (parentUuid === undefined)) throw new ToolInputError('each move needs exactly one of "page" or "parent_uuid"');
        if (parentUuid !== undefined && !isUuid(parentUuid)) throw new ToolInputError('"parent_uuid" must be a block uuid');
        const position = (argString(moveArguments, 'position', { required: false, max: 20 }) ?? 'last-child') as MovePosition;
        if (position !== 'last-child' && position !== 'first-child' && position !== 'after') throw new ToolInputError('"position" must be last-child, first-child or after');
        if (position === 'after' && parentUuid === undefined) throw new ToolInputError('"after" needs "parent_uuid"');
        moveInputs.push({ uuid, ...(page === undefined ? {} : { page }), ...(parentUuid === undefined ? {} : { parentUuid }), position });
      }
      const plans: MovePlan[] = [];
      for (const moveInput of moveInputs) plans.push(await inspectMove(moveInput, toolContext));
      const movedNodeIds = new Set<number>();
      for (const plan of plans) {
        if (movedNodeIds.has(plan.node.id) || plan.descendants.some(({ node }) => movedNodeIds.has(node.id))) {
          throw new ToolInputError('One selected block is inside another selected block. Move only the outer block.');
        }
        for (const { node } of plan.descendants) movedNodeIds.add(node.id);
      }
      for (const plan of plans) {
        if (plan.anchor && movedNodeIds.has(plan.anchor.node.id)) {
          throw new ToolInputError('A move cannot use another block being moved as its destination. Move that block first, then read the page again.');
        }
      }
      const targetUuids = plans.map((plan) => (plan.node.uuid as string).toLowerCase());
      const describeDestination = (plan: MovePlan): string => {
        if (plan.input.page !== undefined) return `${plan.input.position === 'first-child' ? 'the top of' : 'the end of'} page "${plan.destinationPage.title}"`;
        const label = quoteText(plan.anchor?.node.title ?? 'block');
        return plan.input.position === 'after' ? `after ${label} on page "${plan.destinationPage.title}"` : `${plan.input.position === 'first-child' ? 'the top of' : 'the end of'} ${label}`;
      };
      const diffs = plans.map((plan) => ({
        before: `${quoteText(plan.node.title)}\non page "${plan.sourcePage.title}"`,
        after: `${quoteText(plan.node.title)}\n${describeDestination(plan)}`,
      }));
      return {
        approval: {
          tool: 'move_blocks',
          title: plans.length === 1 ? 'Move a block' : `Move ${plans.length} blocks`,
          target: plans.length === 1 ? `block on page "${plans[0]?.sourcePage.title ?? ''}"` : `${plans.length} blocks`,
          body: plans.length === 1 ? { kind: 'diff', before: diffs[0]?.before ?? '', after: diffs[0]?.after ?? '' } : { kind: 'diffs', items: diffs },
          warnings: [],
          alwaysAsk: true,
        },
        targetUuids,
        apply: async ({ signal, progress }) => {
          // Re-run the full policy check after a wait, then make each exact destination move.
          const currentPlans: MovePlan[] = [];
          for (const moveInput of moveInputs) currentPlans.push(await inspectMove(moveInput, toolContext));
          if (currentPlans.some((plan, index) => plan.node.id !== plans[index]?.node.id || plan.destinationPage.id !== plans[index]?.destinationPage.id || plan.anchor?.node.id !== plans[index]?.anchor?.node.id)) {
            throw new Error('One or more source or destination blocks changed. Read the page again first.');
          }
          let completed = 0;
          for (const plan of currentPlans) {
            if (signal?.aborted) throw new AbortedApply(completed, currentPlans.length);
            const options: Record<string, string> = {
              uuid: (plan.node.uuid as string).toLowerCase(),
              pos: plan.input.position === 'after' ? 'sibling' : plan.input.position,
              ...(plan.input.page === undefined ? { 'target-uuid': (plan.anchor?.node.uuid as string).toLowerCase() } : { 'target-page': plan.destinationPage.title }),
            };
            const result = await run({ command: ['upsert', 'block'], graph, options });
            if (!result.ok) throw new Error(`${completed} of ${currentPlans.length} moves applied, then: ${cliMessage(result)}`);
            completed += 1;
            progress?.(completed, currentPlans.length);
          }
          return { summary: `moved ${currentPlans.length} block${currentPlans.length === 1 ? '' : 's'}`, short: `moved ${currentPlans.length} block${currentPlans.length === 1 ? '' : 's'}`, targetUuids };
        },
      };
    }),
  };

  const renamePage: ToolDef | null = deps.editorActions
    ? {
        name: 'rename_page',
        kind: 'write',
        chatOnly: true,
        // Connected apps rename through the Connected apps channel (the card shows in the panel).
        ...(deps.editorActions.forApps ? { apps: true } : {}),
        description:
          'Propose renaming a visible page. The user always sees the old and new title and must approve. ' +
          'The bridge refuses name collisions or any rename that would make the page or a descendant more visible.',
        inputSchema: {
          type: 'object',
          properties: { page: { type: 'string', description: 'Current exact page title' }, new_title: { type: 'string', description: 'New page title' } },
          required: ['page', 'new_title'],
          additionalProperties: false,
        },
        label: () => 'proposing a page rename',
        run: withApproval('rename_page', async (toolArguments, toolContext, _graph) => {
          const oldTitle = (argString(toolArguments, 'page', { required: true, max: 300 }) as string).trim();
          const newTitle = (argString(toolArguments, 'new_title', { required: true, max: 300 }) as string).trim();
          const inspected = await inspectRename(oldTitle, newTitle, toolContext);
          return {
            approval: {
              tool: 'rename_page',
              title: 'Rename a page',
              target: `page "${inspected.page.title}"`,
              body: { kind: 'diff', before: inspected.page.title, after: inspected.next.title },
              warnings: ['Page renaming uses Logseq’s editor API after approval; the bridge rechecks the page and collision before it asks the plugin to act.'],
              alwaysAsk: true,
            },
            targetUuids: inspected.page.uuid ? [inspected.page.uuid.toLowerCase()] : [],
            apply: async () => {
              const fresh = await inspectRename(oldTitle, newTitle, toolContext);
              if (fresh.page.id !== inspected.page.id) throw new Error('The page changed while this card was waiting. Read it again first.');
              if (!fresh.page.uuid) throw new Error('The page no longer has a Logseq id, so it cannot safely be renamed. Read it again first.');
              await deps.editorActions?.renamePage(toolContext, fresh.page.title, fresh.next.title, fresh.page.uuid.toLowerCase());
              return {
                summary: `renamed "${fresh.page.title}" to "${fresh.next.title}"`,
                short: `renamed "${fresh.page.title}"`,
                targetUuids: fresh.page.uuid ? [fresh.page.uuid.toLowerCase()] : [],
              };
            },
          };
        }),
      }
    : null;

  const updatePage: ToolDef = {
    name: 'update_page',
    kind: 'write',
    description:
      'Propose changing tags or ordinary properties on visible pages: one page, or up to ' + MAX_PAGE_UPDATES + ' in one card with "pages" ' +
      '(e.g. tag every book page #book). Privacy tags may only be added, never removed; ' +
      'ai-access may only be added as local-only or none. Every page update is policy-checked and reviewed by the user.',
    inputSchema: {
      type: 'object',
      properties: {
        page: { type: 'string', description: 'Existing page title (one page)' },
        ...PAGE_UPDATE_FIELDS,
        pages: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_PAGE_UPDATES,
          description: 'Several pages in one card, instead of "page"',
          items: { type: 'object', properties: { page: { type: 'string', description: 'Existing page title' }, ...PAGE_UPDATE_FIELDS }, required: ['page'], additionalProperties: false },
        },
      },
      additionalProperties: false,
    },
    label: () => 'proposing page metadata changes',
    run: withApproval('update_page', async (batchArguments, toolContext, graph) => {
      const properties = await deps.reader.properties();
      const preparePage = async (toolArguments: Record<string, unknown>) => {
        const title = (argString(toolArguments, 'page', { required: true, max: 300 }) as string).trim();
        const page = await visiblePage(title, toolContext);
        const privacyFingerprint = (node: GNode): string =>
          JSON.stringify({
            tags: node.tags.map((tag) => [tag.id, tag.title]).sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
            props: [...node.props.entries()].map(([name, values]) => [name, [...values].sort()]).sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
          });
        const beforeFingerprint = privacyFingerprint(page);
        const parseTags = async (value: unknown, field: 'add_tags' | 'remove_tags', action: 'add' | 'remove'): Promise<{ name: string; node?: GNode }[]> => {
          if (value === undefined || value === null) return [];
          if (!Array.isArray(value) || value.length > 20) throw new ToolInputError(`"${field}" must be a list of at most 20 tag names`);
          const parsedTags: { name: string; node?: GNode }[] = [];
          for (const rawTagName of value) {
            const name = cleanTagName(rawTagName, field);
            if (parsedTags.some((entry) => entry.name.toLowerCase() === name.toLowerCase())) continue;
            const permission = deps.policy.tagWrite(name);
            if (permission === 'blocked' || (permission === 'add-only' && action === 'remove')) {
              throw new ToolInputError(`#${name} is one of the user's privacy tags. It can${permission === 'add-only' ? ' only be added' : ' only be changed by the user'}.`);
            }
            parsedTags.push({ name, ...(action === 'add' ? { node: await visibleTag(name, toolContext, permission === 'add-only') } : {}) });
          }
          return parsedTags;
        };
        const addTags = await parseTags(toolArguments.add_tags, 'add_tags', 'add');
        const removeTags = await parseTags(toolArguments.remove_tags, 'remove_tags', 'remove');
        if (addTags.some((add) => removeTags.some((remove) => remove.name.toLowerCase() === add.name.toLowerCase()))) {
          throw new ToolInputError('a tag cannot be both added and removed');
        }
        for (const removed of removeTags) {
          if (!page.tags.some((tag) => tag.title.toLowerCase() === removed.name.toLowerCase())) throw new ToolInputError(`The page does not have #${removed.name}.`);
        }

        const rawSet = toolArguments.set_properties;
        if (rawSet !== undefined && rawSet !== null && (typeof rawSet !== 'object' || Array.isArray(rawSet))) {
          throw new ToolInputError('"set_properties" must be an object like {"priority": "High"}');
        }
        const setEntries = Object.entries((rawSet ?? {}) as Record<string, unknown>);
        if (setEntries.length > 20) throw new ToolInputError('at most 20 properties can be set at once');
        const rawRemove = toolArguments.remove_properties;
        if (rawRemove !== undefined && rawRemove !== null && (!Array.isArray(rawRemove) || rawRemove.length > 20)) {
          throw new ToolInputError('"remove_properties" must be a list of property names');
        }
        type PagePropertySet = { info: PropertyInfo; edn: string; shown: string };
        const sets: PagePropertySet[] = [];
        const removals: PropertyInfo[] = [];
        const warnings: string[] = [];
        let access: 'local-only' | 'none' | null = null;
        const propertyFor = (name: string): PropertyInfo => {
          const property = resolveProperty(properties, name);
          if (!property) throw new ToolInputError(`There is no property "${name}". Use create_property first if it should be new.`);
          if (deps.policy.isProtectedProperty(property.title)) throw new ToolInputError(`"${property.title}" is one of the user's privacy settings; only a new restrictive ai-access mark is allowed here.`);
          if (!canSet(property)) throw new ToolInputError(`"${property.title}" can't be changed by the AI: ${/publish/u.test(property.ident) ? 'it is a publishing setting, which can put pages on the web' : 'Logseq keeps it read-only or its value type is unsupported'}.`);
          return property;
        };
        const convert = async (info: PropertyInfo, value: unknown): Promise<{ edn: string; shown: string }> => {
          const bad = (want: string): ToolInputError => new ToolInputError(`"${info.title}" needs ${want}`);
          if (info.choices.length > 0) {
            const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim().toLowerCase() : '';
            const choice = info.choices.find((candidate) => candidate.title.toLowerCase() === text);
            if (!choice) throw bad(`one of: ${info.choices.map((candidate) => candidate.title).join(', ')}`);
            return { edn: info.type === 'number' ? String(Number(choice.title)) : String(choice.id), shown: choice.title };
          }
          switch (info.type) {
            case 'default':
            case 'url': {
              if (typeof value !== 'string' && typeof value !== 'number') throw bad('text');
              const text = String(value).replace(/\s*\n\s*/g, ' ').trim();
              if (text === '' || text.length > 2000) throw bad('1 to 2000 characters of text');
              if (info.type === 'url' && !/^[a-z][a-z0-9+.-]*:\/\/\S+$/i.test(text)) throw bad('a web address like https://example.com');
              for (const warning of await checkContent(text, toolContext)) if (!warnings.includes(warning)) warnings.push(warning);
              for (const newPage of await newPagesIn(text)) {
                const warning = `Will create new page: ${newPage}`;
                if (!warnings.includes(warning)) warnings.push(warning);
              }
              return { edn: ednString(text), shown: text };
            }
            case 'number': {
              const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value.trim()) : Number.NaN;
              if (!Number.isFinite(number) || Math.abs(number) > 1e15) throw bad('a number');
              return { edn: String(number), shown: String(number) };
            }
            case 'checkbox': {
              const bool = value === true || value === 'true' ? true : value === false || value === 'false' ? false : null;
              if (bool === null) throw bad('true or false');
              return { edn: String(bool), shown: String(bool) };
            }
            case 'datetime': {
              const milliseconds = typeof value === 'string' ? parseDateTime(value) : null;
              if (milliseconds === null) throw bad('a date like 2026-11-05 or 2026-11-05 14:30');
              return { edn: String(milliseconds), shown: formatDateTime(milliseconds) };
            }
            case 'date': {
              const day = typeof value === 'string' ? parseDay(value.trim().replace(/^\[\[(.*)\]\]$/, '$1')) : null;
              if (day === null) throw bad('a date like 2026-11-05');
              const journal = await deps.reader.journalByDay(day);
              if (!journal || !visibleTo(deps.policy.evaluate({ node: journal, chain: [] }).visibility, toolContext.locality)) {
                throw new ToolInputError(`There's no visible journal page for ${formatJournalDay(day)} yet.`);
              }
              return { edn: String(journal.id), shown: formatJournalDay(day) };
            }
            case 'node': {
              if (typeof value !== 'string') throw bad('a page title or ((block uuid))');
              const text = value.trim();
              const blockRef = /^\(\(([^)]+)\)\)$/.exec(text)?.[1] ?? (isUuid(text) ? text : null);
              if (blockRef !== null) {
                const block = await visibleBlock(blockRef, toolContext);
                return { edn: String(block.node.id), shown: `((${block.node.uuid})) ${quoteText(block.node.title, 40)}` };
              }
              const linkedPage = await visiblePage(text.replace(/^#/, '').replace(/^\[\[(.*)\]\]$/, '$1').trim(), toolContext);
              return { edn: String(linkedPage.id), shown: `[[${linkedPage.title}]]` };
            }
            default:
              throw bad('a value type the AI can set');
          }
        };
        for (const [name, value] of setEntries) {
          const normalized = name.trim().replace(/::$/, '').toLowerCase();
          if (normalized === ACCESS_PROPERTY) {
            if (access !== null || page.props.has(ACCESS_PROPERTY)) throw new ToolInputError('ai-access can only be added once to a page that does not already have it. The user must change or remove an existing mark.');
            if (value !== 'local-only' && value !== 'none') throw new ToolInputError('ai-access is one of the user\'s privacy settings. It can only be added as "local-only" or "none".');
            access = value;
            continue;
          }
          const property = propertyFor(name);
          if (sets.some((entry) => entry.info.ident === property.ident)) throw new ToolInputError(`"${property.title}" is set twice`);
          const values = Array.isArray(value) ? value : [value];
          if (values.length === 0) throw new ToolInputError(`"${property.title}": use remove_properties to clear it`);
          if (!property.many && values.length > 1) throw new ToolInputError(`"${property.title}" takes one value`);
          if (values.length > 50) throw new ToolInputError(`"${property.title}" has too many values`);
          const converted: { edn: string; shown: string }[] = [];
          for (const item of values) {
            const result = await convert(property, item);
            if (!converted.some((candidate) => candidate.edn === result.edn)) converted.push(result);
          }
          sets.push({ info: property, edn: property.many ? `[${converted.map((item) => item.edn).join(' ')}]` : (converted[0] as { edn: string }).edn, shown: converted.map((item) => item.shown).join(', ') });
        }
        for (const raw of (rawRemove ?? []) as unknown[]) {
          const name = String(raw).trim().replace(/::$/, '');
          if (name.toLowerCase() === ACCESS_PROPERTY) throw new ToolInputError('ai-access is one of the user\'s privacy settings. It can only be added as a restrictive mark; only the user can remove it.');
          const property = propertyFor(name);
          if (sets.some((entry) => entry.info.ident === property.ident)) throw new ToolInputError(`"${property.title}" is both set and removed`);
          if (page.properties.some((entry) => entry.info.ident === property.ident) && !removals.some((entry) => entry.ident === property.ident)) removals.push(property);
        }
        if (addTags.length === 0 && removeTags.length === 0 && sets.length === 0 && removals.length === 0 && access === null) {
          throw new ToolInputError('this page update changes nothing');
        }
        const hiddenValues = async (entry: PropEntry): Promise<number> => {
          const ids = [...new Set(entry.values.flatMap((value) => [...(value.target ? [value.target.id] : []), ...value.refs.map((reference) => reference.id)]))];
          if (ids.length === 0) return 0;
          const found = new Map((await deps.reader.byIds(ids)).map((node) => [node.id, node]));
          const hidden = new Set(
            ids.filter((id) => {
              const node = found.get(id);
              return !node || !visibleTo(deps.policy.evaluate({ node, chain: chainOf(node) }).visibility, toolContext.locality);
            }),
          );
          return entry.values.filter((value) => (value.target !== null && hidden.has(value.target.id)) || value.refs.some((reference) => hidden.has(reference.id))).length;
        };
        const clearFirst = sets.filter((entry) => page.properties.some((current) => current.info.ident === entry.info.ident)).map((entry) => entry.info.ident);
        for (const ident of [...clearFirst, ...removals.map((property) => property.ident)]) {
          const entry = page.properties.find((property) => property.info.ident === ident);
          if (!entry) continue;
          const unseen = await hiddenValues(entry);
          if (unseen > 0) warnings.push(`Replaces ${unseen} value(s) of "${entry.info.title}" that the AI can't see.`);
        }
        const removedNames = new Set(removeTags.map((tag) => tag.name.toLowerCase()));
        const nextTags = [
          ...page.tags.filter((tag) => !removedNames.has(tag.title.toLowerCase())),
          ...addTags.filter((tag) => !page.tags.some((current) => current.title.toLowerCase() === tag.name.toLowerCase())).map((tag) => ({ id: tag.node?.id ?? -1, title: tag.name, ident: tag.node?.ident ?? null })),
        ];
        const nextProps = new Map(page.props);
        for (const removal of removals) nextProps.delete(removal.title.toLowerCase());
        for (const set of sets) nextProps.set(set.info.title.toLowerCase(), [set.shown]);
        if (access !== null) nextProps.set(ACCESS_PROPERTY, [access]);
        const currentVisibility = deps.policy.evaluate({ node: page, chain: [] }).visibility;
        const nextVisibility = deps.policy.evaluate({ node: { ...page, tags: nextTags, props: nextProps }, chain: [] }).visibility;
        if (!isNoLessRestrictive(nextVisibility, currentVisibility)) {
          throw new ToolInputError('This metadata change would make the page more visible under the privacy rules, so it is not allowed.');
        }
        const tagText = (tags: readonly { title: string; ident: string | null }[]): string =>
          tags.filter((tag) => !tag.ident?.startsWith('logseq.class/')).map((tag) => (/\s/.test(tag.title) ? `#[[${tag.title}]]` : `#${tag.title}`)).join(' ');
        const touched = new Set([...sets.map((set) => set.info.ident), ...removals.map((removal) => removal.ident)]);
        const beforeProps = page.properties.filter((property) => touched.has(property.info.ident)).map((property) => `${property.info.title}:: ${cardValue(property)}`);
        const afterProps = [...sets.map((set) => `${set.info.title}:: ${set.shown}`), ...(access === null ? [] : [`${ACCESS_PROPERTY}:: ${access}`])];
        const before = [`Page "${page.title}"${tagText(page.tags) ? ` ${tagText(page.tags)}` : ''}`, ...beforeProps].join('\n');
        const after = [`Page "${page.title}"${tagText(nextTags) ? ` ${tagText(nextTags)}` : ''}`, ...afterProps].join('\n');
        const targetUuids = page.uuid ? [page.uuid.toLowerCase()] : [];
        return {
          page,
          before,
          after,
          warnings,
          targetUuids,
          /** Re-checks the page, then writes it. */
          apply: async (): Promise<void> => {
            const current = await visiblePage(page.title, toolContext);
            if (current.id !== page.id || privacyFingerprint(current) !== beforeFingerprint) {
              throw new Error('The page changed while this card was waiting. Read it again first.');
            }
            const currentVisibility = deps.policy.evaluate({ node: current, chain: [] }).visibility;
            const proposedVisibility = deps.policy.evaluate({ node: { ...current, tags: nextTags, props: nextProps }, chain: [] }).visibility;
            if (!isNoLessRestrictive(proposedVisibility, currentVisibility)) {
              throw new Error('The privacy rules changed while this card was waiting, so this update would now make the page more visible. Nothing was changed.');
            }
            const options: Record<string, string> = { id: String(page.id) };
            if (addTags.length > 0) options['update-tags'] = tagsEdn(addTags.map((tag) => tag.name));
            if (removeTags.length > 0) options['remove-tags'] = tagsEdn(removeTags.map((tag) => tag.name));
            const clear = [...new Set([...clearFirst, ...removals.map((property) => property.ident)])];
            if (clear.length > 0) options['remove-properties'] = `[${clear.map(ednKeyword).join(' ')}]`;
            const entries = [...sets.map((set) => `${ednKeyword(set.info.ident)} ${set.edn}`)];
            if (access !== null) entries.push((await accessEdn(graph, access)).slice(1, -1));
            if (entries.length > 0) options['update-properties'] = `{${entries.join(' ')}}`;
            const result = await run({ command: ['upsert', 'page'], graph, options });
            if (!result.ok) throw new Error(cliMessage(result));
          },
        };
      };
      if (batchArguments.pages !== undefined && batchArguments.page !== undefined) throw new ToolInputError('give "page" or "pages", not both');
      const rawPages = batchArguments.pages === undefined ? [batchArguments] : batchArguments.pages;
      if (!Array.isArray(rawPages) || rawPages.length === 0 || rawPages.length > MAX_PAGE_UPDATES) throw new ToolInputError(`"pages" must be a list of 1 to ${MAX_PAGE_UPDATES} page updates`);
      const updates: Awaited<ReturnType<typeof preparePage>>[] = [];
      for (const rawPage of rawPages as unknown[]) {
        if (rawPage === null || typeof rawPage !== 'object' || Array.isArray(rawPage)) throw new ToolInputError('each entry in "pages" must be an object with "page"');
        const update = await preparePage(rawPage as Record<string, unknown>);
        if (updates.some((earlier) => earlier.page.id === update.page.id)) throw new ToolInputError(`page "${update.page.title}" is updated twice`);
        updates.push(update);
      }
      const warnings = [...new Set(updates.flatMap((update) => update.warnings))];
      const targetUuids = updates.flatMap((update) => update.targetUuids);
      const only = updates.length === 1 ? updates[0] : undefined;
      return {
        approval: {
          tool: 'update_page',
          title: only ? 'Change page tags or properties' : `Change tags or properties on ${updates.length} pages`,
          target: only ? `page "${only.page.title}"` : `${updates.length} pages`,
          body: only ? { kind: 'diff', before: only.before, after: only.after } : { kind: 'diffs', items: updates.map((update) => ({ before: update.before, after: update.after })) },
          warnings,
          alwaysAsk: true,
        },
        targetUuids,
        apply: async ({ signal, progress }) => {
          let doneCount = 0;
          for (const update of updates) {
            if (signal?.aborted) throw new AbortedApply(doneCount, updates.length);
            try {
              await update.apply();
            } catch (error) {
              if (updates.length === 1) throw error;
              throw new Error(`${doneCount} of ${updates.length} pages updated, then "${update.page.title}": ${(error as Error).message}`);
            }
            doneCount += 1;
            progress?.(doneCount, updates.length);
          }
          return only
            ? { summary: `updated page "${only.page.title}"`, short: `updated "${only.page.title}"`, targetUuids }
            : { summary: `updated ${updates.length} pages: ${updates.map((update) => `"${update.page.title}"`).join(', ')}`, short: `updated ${updates.length} pages`, targetUuids };
        },
      };
    }),
  };

  const createTagTool: ToolDef = {
    name: 'create_tag',
    kind: 'write',
    description: 'Propose creating a tag, optionally with existing ordinary properties in its schema. Tags that could make notes more visible cannot be created by the AI.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string', description: 'Tag name, without #' }, schema_properties: { type: 'array', items: { type: 'string' }, maxItems: 30 } },
      required: ['name'],
      additionalProperties: false,
    },
    label: () => 'proposing a new tag',
    run: withApproval('create_tag', async (toolArguments, _toolContext, graph) => {
      const name = cleanTagName(toolArguments.name, 'name');
      if (deps.policy.tagWrite(name) === 'blocked') throw new ToolInputError(`#${name} can make notes more visible under the user's privacy rules, so only the user may create it.`);
      if (await tagExists(graph, name)) throw new ToolInputError(`A tag named "${name}" can't be created (it may already exist).`);
      const schema = await schemaPropertyNames(toolArguments.schema_properties, 'schema_properties');
      return {
        approval: {
          tool: 'create_tag',
          title: 'Create a tag',
          target: 'new tag',
          body: { kind: 'diff', before: '(no tag)', after: `#${name}${schema.length ? `\nschema: ${schema.join(', ')}` : ''}` },
          warnings: [],
          alwaysAsk: true,
        },
        targetUuids: [],
        apply: async () => {
          if (await tagExists(graph, name)) throw new Error(`A tag named "${name}" now exists. Read tags again first.`);
          const result = await run({ command: ['upsert', 'tag'], graph, options: { name, ...(schema.length ? { 'add-properties': tagsEdn(schema) } : {}) } });
          if (!result.ok) throw new Error(cliMessage(result));
          return { summary: `created #${name}`, short: `created #${name}`, targetUuids: await uuidsOf(resultIds(result.json)), created: await uuidsOf(resultIds(result.json)) };
        },
      };
    }),
  };

  const updateTag: ToolDef = {
    name: 'update_tag',
    kind: 'write',
    description: 'Propose renaming a normal tag or changing its schema. Privacy tags and tags that could make notes more visible are user-only.',
    inputSchema: {
      type: 'object',
      properties: {
        tag: { type: 'string', description: 'Existing tag name' },
        new_name: { type: 'string', description: 'Optional new tag name' },
        add_schema_properties: { type: 'array', items: { type: 'string' }, maxItems: 30 },
        remove_schema_properties: { type: 'array', items: { type: 'string' }, maxItems: 30 },
      },
      required: ['tag'],
      additionalProperties: false,
    },
    label: () => 'proposing a tag schema change',
    run: withApproval('update_tag', async (toolArguments, toolContext, graph) => {
      const name = cleanTagName(toolArguments.tag, 'tag');
      const tag = await visibleTag(name, toolContext);
      const nextName = toolArguments.new_name === undefined || toolArguments.new_name === null ? tag.title : cleanTagName(toolArguments.new_name, 'new_name');
      if (deps.policy.tagWrite(tag.title) !== 'normal' || deps.policy.tagWrite(nextName) !== 'normal') {
        throw new ToolInputError('A privacy tag can only be added to notes; only the user may rename it or change its schema.');
      }
      if (nextName.toLowerCase() !== tag.title.toLowerCase() && (await tagExists(graph, nextName))) {
        throw new ToolInputError(`A tag named "${nextName}" already exists.`);
      }
      const add = await schemaPropertyNames(toolArguments.add_schema_properties, 'add_schema_properties');
      const remove = await schemaPropertyNames(toolArguments.remove_schema_properties, 'remove_schema_properties');
      if (add.some((property) => remove.some((removed) => removed.toLowerCase() === property.toLowerCase()))) throw new ToolInputError('a schema property cannot be both added and removed');
      if (nextName === tag.title && add.length === 0 && remove.length === 0) throw new ToolInputError('this tag update changes nothing');
      const before = `#${tag.title}`;
      const schemaLines = [...remove.map((property) => `- schema: ${property}`), ...add.map((property) => `+ schema: ${property}`)];
      const after = [`#${nextName}`, ...schemaLines].join('\n');
      const targetUuids = tag.uuid ? [tag.uuid.toLowerCase()] : [];
      return {
        approval: { tool: 'update_tag', title: 'Change a tag schema', target: `#${tag.title}`, body: { kind: 'diff', before, after }, warnings: [], alwaysAsk: true },
        targetUuids,
        apply: async () => {
          const fresh = await visibleTag(tag.title, toolContext);
          if (fresh.id !== tag.id) throw new Error('The tag changed while this card was waiting. Read tags again first.');
          if (nextName.toLowerCase() !== tag.title.toLowerCase() && (await tagExists(graph, nextName))) throw new Error(`A tag named "${nextName}" now exists. Read tags again first.`);
          const result = await run({
            command: ['upsert', 'tag'],
            graph,
            options: { id: String(tag.id), ...(nextName === tag.title ? {} : { name: nextName }), ...(add.length ? { 'add-properties': tagsEdn(add) } : {}), ...(remove.length ? { 'remove-properties': tagsEdn(remove) } : {}) },
          });
          if (!result.ok) throw new Error(cliMessage(result));
          return { summary: `updated #${tag.title}`, short: `updated #${tag.title}`, targetUuids };
        },
      };
    }),
  };

  const schemaType = (value: unknown, field: string): 'default' | 'number' | 'date' | 'checkbox' | 'url' => {
    if (value === undefined || value === null) throw new ToolInputError(`"${field}" is required`);
    if (value !== 'default' && value !== 'number' && value !== 'date' && value !== 'checkbox' && value !== 'url') {
      throw new ToolInputError(`"${field}" must be default, number, date, checkbox or url`);
    }
    return value;
  };

  const schemaCardinality = (value: unknown, field: string): 'one' | 'many' => {
    if (value === undefined || value === null) throw new ToolInputError(`"${field}" is required`);
    if (value !== 'one' && value !== 'many') throw new ToolInputError(`"${field}" must be one or many`);
    return value;
  };

  const createProperty: ToolDef = {
    name: 'create_property',
    kind: 'write',
    description: 'Propose creating a new ordinary property schema. Privacy properties and existing names are user-only.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, type: { type: 'string', enum: ['default', 'number', 'date', 'checkbox', 'url'] }, cardinality: { type: 'string', enum: ['one', 'many'] } },
      required: ['name', 'type', 'cardinality'],
      additionalProperties: false,
    },
    label: () => 'proposing a new property',
    run: withApproval('create_property', async (toolArguments, _toolContext, graph) => {
      const name = (argString(toolArguments, 'name', { required: true, max: 80 }) as string).trim().replace(/::$/, '');
      if (!PROPERTY_NAME_RE.test(name)) throw new ToolInputError('"name" must be 1 to 80 characters on one line');
      if (deps.policy.isProtectedProperty(name)) throw new ToolInputError(`"${name}" is one of the user's privacy properties and only the user may create it.`);
      const properties = await deps.reader.properties();
      if (resolveProperty(properties, name)) throw new ToolInputError(`A property named "${name}" already exists.`);
      const type = schemaType(toolArguments.type, 'type');
      const cardinality = schemaCardinality(toolArguments.cardinality, 'cardinality');
      return {
        approval: { tool: 'create_property', title: 'Create a property', target: 'new property', body: { kind: 'diff', before: '(no property)', after: `${name}\ntype: ${type}\ncardinality: ${cardinality}` }, warnings: [], alwaysAsk: true },
        targetUuids: [],
        apply: async () => {
          if (resolveProperty(await deps.reader.properties(), name)) throw new Error(`A property named "${name}" now exists. Read properties again first.`);
          const result = await run({ command: ['upsert', 'property'], graph, options: { name, type, cardinality } });
          if (!result.ok) throw new Error(cliMessage(result));
          const created = await uuidsOf(resultIds(result.json));
          deps.reader.dropPropertyCache();
          return { summary: `created property "${name}"`, short: `created "${name}"`, targetUuids: created, created };
        },
      };
    }),
  };

  const updatePropertySchema: ToolDef = {
    name: 'update_property_schema',
    kind: 'write',
    description: 'Propose changing the type or cardinality of one visible ordinary property. This never changes a privacy property or a Logseq built-in property.',
    inputSchema: {
      type: 'object',
      properties: { name: { type: 'string' }, type: { type: 'string', enum: ['default', 'number', 'date', 'checkbox', 'url'] }, cardinality: { type: 'string', enum: ['one', 'many'] } },
      required: ['name'],
      additionalProperties: false,
    },
    label: () => 'proposing a property schema change',
    run: withApproval('update_property_schema', async (toolArguments, toolContext, graph) => {
      const name = argString(toolArguments, 'name', { required: true, max: 200 }) as string;
      const properties = await deps.reader.properties();
      const property = resolveProperty(properties, name);
      if (!property || property.builtIn || !/^(?:user\.property|plugin\.property\.[^/]+)\//u.test(property.ident) || deps.policy.isProtectedProperty(property.title)) {
        throw new ToolInputError(`No editable ordinary property named "${name}".`);
      }
      const node = (await deps.reader.byIds([property.id]))[0];
      if (!node || !visibleTo(deps.policy.evaluate({ node, chain: [] }).visibility, toolContext.locality)) throw new ToolInputError(`No editable ordinary property named "${name}".`);
      if (toolArguments.type === undefined && toolArguments.cardinality === undefined) throw new ToolInputError('give "type", "cardinality", or both');
      const nextType = toolArguments.type === undefined || toolArguments.type === null ? property.type : schemaType(toolArguments.type, 'type');
      const nextCardinality = toolArguments.cardinality === undefined || toolArguments.cardinality === null ? (property.many ? 'many' : 'one') : schemaCardinality(toolArguments.cardinality, 'cardinality');
      if (nextType === property.type && nextCardinality === (property.many ? 'many' : 'one')) throw new ToolInputError('this property schema update changes nothing');
      const targetUuids = node.uuid ? [node.uuid.toLowerCase()] : [];
      return {
        approval: {
          tool: 'update_property_schema',
          title: 'Change a property schema',
          target: `property "${property.title}"`,
          body: { kind: 'diff', before: `${property.title}\ntype: ${property.type ?? 'unknown'}\ncardinality: ${property.many ? 'many' : 'one'}`, after: `${property.title}\ntype: ${nextType ?? 'unknown'}\ncardinality: ${nextCardinality}` },
          warnings: ['Changing a property type or cardinality can change how Logseq interprets existing values.'],
          alwaysAsk: true,
        },
        targetUuids,
        apply: async () => {
          const current = resolveProperty(await deps.reader.properties(), property.ident);
          if (!current || current.id !== property.id || current.type !== property.type || current.many !== property.many) throw new Error('The property changed while this card was waiting. Read properties again first.');
          const result = await run({ command: ['upsert', 'property'], graph, options: { id: String(property.id), ...(toolArguments.type === undefined || toolArguments.type === null ? {} : { type: nextType as string }), ...(toolArguments.cardinality === undefined || toolArguments.cardinality === null ? {} : { cardinality: nextCardinality }) } });
          if (!result.ok) throw new Error(cliMessage(result));
          deps.reader.dropPropertyCache();
          return { summary: `updated property "${property.title}"`, short: `updated "${property.title}"`, targetUuids };
        },
      };
    }),
  };

  // ---------- memory ----------

  const memoryPage = async (toolContext: ToolContext): Promise<GNode | null> => {
    const title = (deps.memory as { title: string }).title;
    const page = await deps.reader.pageByTitle(title);
    if (page && !visibleTo(deps.policy.evaluate({ node: page, chain: [] }).visibility, toolContext.locality)) {
      throw new ToolInputError(`The memory page "${title}" is hidden by the user's privacy settings, so nothing can be saved there.`);
    }
    return page;
  };

  /** A memory is a block on the memory page (top level). */
  const memoryBlock = async (uuid: string, toolContext: ToolContext, page: GNode | null): Promise<GNode> => {
    const { node } = await visibleBlock(uuid, toolContext);
    if (!page || node.pageId !== page.id || node.parentId !== page.id) {
      throw new ToolInputError(`${uuid} isn't a memory (memories are the top-level blocks of the page "${page?.title ?? deps.memory?.title}").`);
    }
    return node;
  };

  const remember: ToolDef = {
    name: 'remember',
    kind: 'write',
    description:
      "Save one lasting fact or preference to the user's AI memory page, so later chats know it. One short line, phrased as a fact. " +
      'To change an existing memory, give its id as "replaces". The user sees it on a card and approves it.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The fact, e.g. "Prefers answers in Ukrainian, short"' },
        replaces: { type: 'string', description: 'Id of the memory this one replaces ([id:...] in the memory list)' },
      },
      required: ['text'],
      additionalProperties: false,
    },
    label: (toolArguments) => (toolArguments.replaces ? 'updating a memory' : 'saving to memory'),
    run: withApproval('remember', async (toolArguments, toolContext, graph) => {
      const rawMemoryText = argString(toolArguments, 'text', { required: true, max: 2000 }) as string;
      const text = rawMemoryText.replace(/\s*\n\s*/g, ' ').trim();
      if (text === '' || text.length > 500) throw new ToolInputError('a memory is one line of 1 to 500 characters');
      const replaces = argString(toolArguments, 'replaces', { required: false, max: 64 })?.toLowerCase();
      const warnings = await checkContent(text, toolContext);
      for (const pageTitle of await newPagesIn(text)) warnings.push(`Will create new page: ${pageTitle}`);
      const title = (deps.memory as { title: string }).title;
      const page = await memoryPage(toolContext);
      const existingMemory = replaces !== undefined ? await memoryBlock(replaces, toolContext, page) : null;
      // A local model's memories stay local: they get ai-access:: local-only, so no cloud model reads them.
      let localOnly: string | null = null;
      if (toolContext.locality === 'local') {
        const accessProperty = [...(await deps.reader.properties()).values()].find((property) => !property.builtIn && property.title.toLowerCase() === ACCESS_PROPERTY);
        if (!accessProperty) throw new ToolInputError(`A local model's memory must be marked "${ACCESS_PROPERTY}:: local-only", but this graph has no "${ACCESS_PROPERTY}" property yet.`);
        localOnly = `{${ednKeyword(accessProperty.ident)} ${ednString('local-only')}}`;
        warnings.push('Saved as local-only: cloud models will not see this memory.');
      }
      return {
        approval: {
          tool: 'remember',
          title: existingMemory ? 'Update a memory' : 'Remember',
          target: `page "${page?.title ?? title}"${page ? '' : ' (new page)'}`,
          body: existingMemory ? { kind: 'diffs', items: [{ before: existingMemory.title, after: text }] } : { kind: 'text', text },
          warnings,
        },
        targetUuids: page?.uuid ? [page.uuid] : [],
        ...(existingMemory?.uuid ? { ownTargets: [existingMemory.uuid.toLowerCase()] } : {}),
        apply: async () => {
          if (!page) {
            // The page carries the AI tag once; its memories don't each need it.
            const createPageResult = await run({ command: ['upsert', 'page'], graph, options: { page: title, 'update-tags': tagsEdn([aiTag]) } });
            if (!createPageResult.ok) throw new Error(`couldn't create the memory page: ${cliMessage(createPageResult)}`);
          }
          const options: Record<string, string> = existingMemory
            ? { uuid: (existingMemory.uuid as string).toLowerCase(), content: text }
            : { 'target-page': page?.title ?? title, pos: 'last-child', content: text };
          if (localOnly) options['update-properties'] = localOnly;
          const cliResult = await run({ command: ['upsert', 'block'], graph, options });
          if (!cliResult.ok) throw new Error(cliMessage(cliResult));
          deps.memory?.invalidate();
          const uuids = existingMemory?.uuid ? [existingMemory.uuid.toLowerCase()] : await uuidsOf(resultIds(cliResult.json));
          return {
            summary: `${existingMemory ? 'updated the memory' : 'saved to memory'}${uuids[0] ? ` [id:${uuids[0]}]` : ''}`,
            short: existingMemory ? 'memory updated' : 'remembered',
            targetUuids: uuids,
            ...(existingMemory ? {} : { created: uuids }),
          };
        },
      };
    }),
  };

  const forget: ToolDef = {
    name: 'forget',
    kind: 'write',
    description: "Remove one memory from the user's AI memory page (by its id from the memory list), e.g. when it's wrong or outdated. The user approves it.",
    inputSchema: { type: 'object', properties: { uuid: { type: 'string' } }, required: ['uuid'], additionalProperties: false },
    label: () => 'removing a memory',
    run: withApproval('forget', async (toolArguments, toolContext, graph) => {
      const uuid = (argString(toolArguments, 'uuid', { required: true, max: 64 }) as string).toLowerCase();
      const page = await memoryPage(toolContext);
      const node = await memoryBlock(uuid, toolContext, page);
      return {
        approval: { tool: 'forget', title: 'Forget a memory', target: `page "${page?.title}"`, body: { kind: 'remove', text: `- ${node.title}` }, warnings: [] },
        targetUuids: [uuid],
        ownTargets: [uuid],
        apply: async () => {
          const cliResult = await run({ command: ['remove', 'block'], graph, options: { uuid } });
          if (!cliResult.ok) throw new Error(cliMessage(cliResult));
          deps.memory?.invalidate();
          return { summary: 'removed the memory', short: 'forgotten', targetUuids: [uuid] };
        },
      };
    }),
  };

  const newPageTitle = async (title: string): Promise<string> => {
    for (let suffixNumber = 1; suffixNumber <= 50; suffixNumber++) {
      const candidate = suffixNumber === 1 ? title : `${title} (${suffixNumber})`;
      if (!(await deps.reader.pageByTitle(candidate))) return candidate;
    }
    throw new ToolInputError(`There are too many pages named "${title}".`);
  };

  /** Exact text, one call per message: a blocks file would read a line like "key:: value" as a property. */
  const saveChat = withApproval('save_chat', async (toolArguments, _toolContext, graph) => {
    const { title, existing, messages, keepLocal, saved } = toolArguments as unknown as SaveChatInput;
    const page = existing ? await deps.reader.pageByTitle(existing) : null;
    const name = page?.title ?? (await newPageTitle(title));
    const total = messages.length;
    const text = messages.join('\n\n');
    const warnings = linkWarnings(text);
    if (keepLocal) warnings.unshift(`Part of this chat was with a local model, so the page gets #${PRIVATE_TAG} and ${ACCESS_PROPERTY}:: local-only, and cloud models can't read it.`);
    return {
      approval: {
        tool: 'save_chat',
        title: `Save ${total} message${total === 1 ? '' : 's'} to a page`,
        target: `page "${name}"${page ? ', at the end' : ' (new page)'}`,
        body: { kind: 'text', text: text.length > 2000 ? `${text.slice(0, 2000)}…` : text },
        warnings,
        alwaysAsk: true,
      },
      targetUuids: page?.uuid ? [page.uuid] : [],
      apply: async ({ signal, progress }) => {
        const tags = [CHAT_TAG, aiTag, ...(keepLocal ? [PRIVATE_TAG] : [])];
        for (const tagName of tags) await createTag(graph, tagName);
        // #private can be taken off the Local list, and ai-access can't.
        const access = keepLocal ? { 'update-properties': await accessEdn(graph, 'local-only') } : {};
        const createPageResult = await run({ command: ['upsert', 'page'], graph, options: { page: name, 'update-tags': tagsEdn(tags), ...access } });
        if (!createPageResult.ok) throw new Error(cliMessage(createPageResult));
        let savedMessageCount = 0;
        try {
          for (const content of messages) {
            if (signal?.aborted) throw new AbortedApply(savedMessageCount, total);
            const cliResult = await run({ command: ['upsert', 'block'], graph, options: { 'target-page': name, pos: 'last-child', content } });
            if (!cliResult.ok) throw new Error(cliMessage(cliResult));
            savedMessageCount++;
            progress?.(savedMessageCount, total);
          }
        } finally {
          await saved(name, savedMessageCount);
        }
        return { summary: `saved ${total} messages to "${name}"`, short: `saved to "${name}"`, targetUuids: [] };
      },
    };
  });

  const postReply = async (uuid: string, text: string, comment: boolean): Promise<string[]> => {
    await deps.ensureGraph();
    const graph = writable();
    await ensureTag(graph);
    const cliResult = await run({
      command: ['upsert', 'block'],
      graph,
      options: { 'target-uuid': uuid.toLowerCase(), pos: comment ? 'sibling' : 'last-child', content: text, 'update-tags': tagsEdn(comment ? [COMMENT_TAG, aiTag] : [aiTag]) },
    });
    if (!cliResult.ok) throw new Error(cliMessage(cliResult));
    return uuidsOf(resultIds(cliResult.json));
  };

  return {
    tools: [
      insertBlocks,
      updateBlocks,
      updatePage,
      moveBlocks,
      ...(renamePage ? [renamePage] : []),
      createTask,
      createPage,
      createTagTool,
      updateTag,
      createProperty,
      updatePropertySchema,
      removeBlocks,
      removePages,
      ...(deps.memory ? [remember, forget] : []),
    ],
    localTools: [markPage],
    actions: {
      saveChat: (input, toolContext) => saveChat(input as unknown as Record<string, unknown>, toolContext),
      replyWarnings: async (text, toolContext) => [...tagsIn(text).filter((tag) => deps.policy.isProtectedTag(tag)).map((tag) => `Contains #${tag}, one of your privacy tags.`), ...(await contentWarnings(text, toolContext))],
      postReply,
    },
  };
}
