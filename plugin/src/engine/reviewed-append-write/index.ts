import { chainOf, isPage } from '../../../../core/src/graph/graph-entities.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import type { AuditPort } from '../../../../core/src/contracts/audit.ts';
import { isUuid } from '../../../../core/src/graph/graph-query.ts';
import { isNoLessRestrictive } from '../../../../core/src/policy/privacy-policy.ts';
import { reviewProposedText } from '../proposed-text/index.ts';
import { visibleTo } from '../privacy/index.ts';
import type { Policy } from '../privacy/index.ts';
import { PluginEngineSdkInsertWriter } from '../sdk-insert-writer/index.ts';
import type { SdkInsertPlacement } from '../sdk-insert-writer/index.ts';
import { argString, ToolInputError } from '../tool-runner/index.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../tool-runner/index.ts';

export const PLUGIN_ENGINE_APPEND_BLOCKS_TOOL = 'append_blocks';

export type AppendPosition = 'last-child' | 'first-child' | 'before' | 'after';
const POSITIONS: readonly AppendPosition[] = ['last-child', 'first-child', 'before', 'after'];

function outlineOrder(first: GNode, second: GNode): number {
  return first.order < second.order ? -1 : first.order > second.order ? 1 : first.id - second.id;
}

type AppendTurnHandles = { byRef: Map<string, string>; byUuid: Map<string, string> };
const MAX_APPEND_HANDLE_TURNS = 200;
const MAX_APPEND_HANDLES_PER_TURN = 500;

/** Opaque in-memory block handles for one local model turn. */
export class PluginEngineAppendHandleStore {
  #turns = new Map<string, AppendTurnHandles>();

  bind(chatId: string, turnId: string, node: GNode): string {
    if (!node.uuid || !isUuid(node.uuid)) throw new ToolInputError('This visible block cannot be used as an append target.');
    const key = this.#key(chatId, turnId);
    let handles = this.#turns.get(key);
    if (!handles) {
      if (this.#turns.size >= MAX_APPEND_HANDLE_TURNS) this.#turns.delete(this.#turns.keys().next().value as string);
      handles = { byRef: new Map(), byUuid: new Map() };
      this.#turns.set(key, handles);
    }
    const uuid = node.uuid.toLowerCase();
    const existing = handles.byUuid.get(uuid);
    if (existing) return existing;
    if (handles.byRef.size >= MAX_APPEND_HANDLES_PER_TURN) throw new ToolInputError('Too many append targets were read in this turn.');
    const reference = 'b' + String(handles.byRef.size + 1);
    handles.byRef.set(reference, uuid);
    handles.byUuid.set(uuid, reference);
    return reference;
  }

  resolve(chatId: string | undefined, turnId: string | undefined, reference: string): string {
    if (!chatId || !turnId || !/^b[1-9][0-9]{0,3}$/u.test(reference)) throw new ToolInputError('The append target reference is unavailable. Read the page again.');
    const uuid = this.#turns.get(this.#key(chatId, turnId))?.byRef.get(reference);
    if (!uuid) throw new ToolInputError('The append target reference is unavailable. Read the page again.');
    return uuid;
  }

  #key(chatId: string, turnId: string): string {
    return chatId + ':' + turnId;
  }
}

export type PluginEngineReviewedAppendWriteOptions = {
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  /** Must reject a changed graph or privacy snapshot before every graph access. */
  ensureGraph: () => Promise<void>;
  writer: PluginEngineSdkInsertWriter;
  audit: AuditPort;
  resolveParentRef?: (reference: string, context: ToolContext) => string;
};

function onlyArguments(args: Record<string, unknown>, parentField: 'parent_uuid' | 'parent_ref'): void {
  for (const key of Object.keys(args)) {
    if (key !== parentField && key !== 'page' && key !== 'markdown' && key !== 'position') throw new ToolInputError('"' + key + '" is not supported by native append_blocks');
  }
}

function abortDetail(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/**
 * Adds new blocks beside or under a visible block, or at the top or end of a
 * visible page, after the user approves the exact outline. Every position is
 * built from the three insert calls verified exact on Logseq DB 2.0.2:
 * "last child" and "end of page" go after the current last child, because
 * Logseq's own child insert puts blocks first.
 */
export function pluginEngineReviewedAppendWriteTool(options: PluginEngineReviewedAppendWriteOptions): ToolDef {
  if (!options || !options.reader || !options.policy || typeof options.ensureGraph !== 'function' || !(options.writer instanceof PluginEngineSdkInsertWriter) || !options.audit) {
    throw new Error('plugin-engine reviewed append write requires reader, policy, graph guard, SDK writer, and audit');
  }

  const visibleTarget = async (parentUuid: string, context: ToolContext): Promise<GNode> => {
    await options.ensureGraph();
    const parent = (await options.reader.byUuids([parentUuid])).find((candidate) => candidate.uuid?.toLowerCase() === parentUuid.toLowerCase());
    if (!parent || parent.createdFromProperty !== null || !visibleTo(options.policy.evaluate({ node: parent, chain: chainOf(parent) }).visibility, context.locality)) {
      throw new ToolInputError('The target page or block is unavailable.');
    }
    return parent;
  };
  const visiblePage = async (title: string, context: ToolContext): Promise<GNode> => {
    await options.ensureGraph();
    const page = await options.reader.pageByTitle(title);
    if (!page || !isPage(page) || !page.uuid || !visibleTo(options.policy.evaluate({ node: page, chain: [] }).visibility, context.locality)) throw new ToolInputError(`The page "${title}" is unavailable.`);
    return page;
  };

  const record = async (
    context: ToolContext,
    view: Parameters<NonNullable<ToolContext['resolved']>>[0],
    outcome: 'applied' | 'rejected' | 'failed' | 'aborted',
    detail: string,
    targetUuids: string[],
  ): Promise<void> => {
    context.resolved?.(view, outcome, detail);
    await options.audit.record({
      kind: 'write',
      chatId: context.chatId ?? 'plugin',
      ...(context.turnId === undefined ? {} : { turnId: context.turnId }),
      ...(context.client === undefined ? {} : { client: context.client }),
      tool: PLUGIN_ENGINE_APPEND_BLOCKS_TOOL,
      outcome,
      targetUuids,
      locality: context.locality,
    });
  };
  const parentField = options.resolveParentRef ? 'parent_ref' : 'parent_uuid';

  /** Siblings and children include hidden blocks: positions must be real, though only UUIDs are used. */
  const placementFor = async (target: GNode, position: AppendPosition): Promise<SdkInsertPlacement> => {
    if (!target.uuid) throw new ToolInputError('The target cannot be safely located. Read it again first.');
    if (position === 'before') return { anchor: target.uuid, options: { sibling: true, before: true } };
    if (position === 'after') return { anchor: target.uuid, options: { sibling: true } };
    if (position === 'first-child') return { anchor: target.uuid, options: { sibling: false } };
    const pageId = isPage(target) ? target.id : target.pageId;
    if (pageId === null) throw new ToolInputError('The target cannot be safely located. Read it again first.');
    const last = (await options.reader.pageBlocks(pageId)).filter((block) => block.parentId === target.id && block.createdFromProperty === null).sort(outlineOrder).at(-1);
    return last?.uuid ? { anchor: last.uuid, options: { sibling: true } } : { anchor: target.uuid, options: { sibling: false } };
  };

  return {
    name: PLUGIN_ENGINE_APPEND_BLOCKS_TOOL,
    kind: 'write',
    chatOnly: true,
    description:
      'Propose adding blocks next to or under one block from this turn\'s page read, or at the top or end of an existing visible page. "position": last-child (default: after the block\'s existing children, or at the end of the page), first-child (first under the block, or the top of the page), before or after (beside the block; blocks only). Text may use [[Page]] links and #tags; a missing page or tag is created, and the card says so. No block references, macros or property lines. The user always sees the exact outline and must approve it.',
    inputSchema: {
      type: 'object',
      properties: {
        [parentField]: { type: 'string', description: 'Opaque append reference from get_page in this same turn' },
        page: { type: 'string', description: 'Existing visible page title; use instead of the block reference' },
        markdown: { type: 'string', description: 'Outline, e.g. "- Summary [[Project]]\\n  - point one #idea"' },
        position: { type: 'string', enum: [...POSITIONS], description: 'Where the blocks go; default last-child' },
      },
      required: ['markdown'],
      additionalProperties: false,
    },
    label: () => 'proposing new blocks',
    run: async (args, context): Promise<ToolOutput> => {
      onlyArguments(args, parentField);
      if (!context.approve) throw new ToolInputError('Writes need the Logseq AI panel, where you approve them.');
      const parentInput = args[parentField];
      const pageInput = args.page;
      if ((parentInput === undefined) === (pageInput === undefined)) throw new ToolInputError(`Give exactly one of "${parentField}" or "page".`);
      const markdown = argString(args, 'markdown', { required: true, max: 50_000 }) as string;
      const position = (argString(args, 'position', { required: false, max: 20 }) ?? 'last-child') as AppendPosition;
      if (!POSITIONS.includes(position)) throw new ToolInputError('"position" must be last-child, first-child, before or after');
      if (pageInput !== undefined && (position === 'before' || position === 'after')) throw new ToolInputError('"before" and "after" need a block reference, not a page.');
      let target: GNode;
      let parentUuid: string;
      if (parentInput !== undefined) {
        const reference = argString(args, parentField, { required: true, max: 64 }) as string;
        parentUuid = options.resolveParentRef ? options.resolveParentRef(reference, context) : reference;
        target = await visibleTarget(parentUuid, context);
      } else {
        const title = argString(args, 'page', { required: true, max: 300 }) as string;
        target = await visiblePage(title, context);
        parentUuid = target.uuid as string;
      }
      const plan = options.writer.plan(parentUuid, markdown);
      // One review over every block's text: links and tags are looked up once.
      const contents = plan.markdown.split('\n').map((line) => line.replace(/^ *- /u, '')).join('\n');
      const warnings = await reviewProposedText(contents, { reader: options.reader, policy: options.policy, locality: context.locality });
      if (!isPage(target) && (position === 'before' || position === 'after')) {
        // Beside a block is not inside it: its privacy tags don't cover the new blocks.
        const chain = chainOf(target);
        const parentNode = chain[0];
        if (parentNode) {
          const targetVisibility = options.policy.evaluate({ node: target, chain }).visibility;
          const parentVisibility = options.policy.evaluate({ node: parentNode, chain: chain.slice(1) }).visibility;
          if (!isNoLessRestrictive(parentVisibility, targetVisibility)) warnings.push('These blocks go beside, not inside, a block only local models can read, so they will not be private.');
        }
      }
      const pageTitle = isPage(target) ? target.title : (chainOf(target).at(-1)?.title ?? '?');
      const where = isPage(target)
        ? `page "${target.title}", ${position === 'first-child' ? 'at the top' : 'at the end'}`
        : `${position === 'before' ? 'before' : position === 'after' ? 'after' : position === 'first-child' ? 'first under' : 'at the end of'} the selected block on page "${pageTitle}"`;
      await placementFor(target, position);
      const { view, decision } = await context.approve({
        tool: PLUGIN_ENGINE_APPEND_BLOCKS_TOOL,
        title: `Add ${plan.blocks} block${plan.blocks === 1 ? '' : 's'}?`,
        target: where,
        body: { kind: 'blocks', text: plan.markdown },
        warnings,
        alwaysAsk: true,
      });
      const rejected = decision.decision !== 'apply';
      if (rejected || abortDetail(decision.signal)) {
        const aborted = decision.reason === 'aborted' || abortDetail(decision.signal);
        await record(context, view, aborted ? 'aborted' : 'rejected', aborted ? 'nothing applied' : (decision.reason ?? 'rejected'), target.uuid ? [target.uuid] : []);
        return {
          text: aborted
            ? 'The user aborted this change; nothing was changed. Do not retry it unless they ask.'
            : 'The user rejected this change; nothing was changed. Do not retry it unless they ask.',
          sentUuids: [],
          hiddenCount: 0,
        };
      }
      try {
        // The parent may have moved or gained a restrictive ancestor while the
        // card was open, so the just-approved target is checked again.
        const current = isPage(target) ? await visiblePage(target.title, context) : await visibleTarget(plan.targetUuid, context);
        if (current.id !== target.id || current.uuid !== target.uuid) throw new ToolInputError('The target changed while approval was open. Read it again first.');
        // Siblings may have changed while the card was open: place against the live outline.
        const created = await options.writer.insert(plan, await placementFor(current, position), decision.signal);
        await record(context, view, 'applied', `${created.length} blocks`, [...(target.uuid ? [target.uuid] : []), ...created]);
        return { text: `Applied: added ${created.length} block${created.length === 1 ? '' : 's'}.`, sentUuids: [], hiddenCount: 0 };
      } catch (error) {
        if (abortDetail(decision.signal) || (error instanceof Error && error.name === 'AbortError')) {
          await record(context, view, 'aborted', 'nothing applied', target.uuid ? [target.uuid] : []);
          return { text: 'The user aborted this change; nothing was changed. Do not retry it unless they ask.', sentUuids: [], hiddenCount: 0 };
        }
        const detail = error instanceof Error ? error.message : 'Logseq refused the change';
        await record(context, view, 'failed', detail.slice(0, 500), target.uuid ? [target.uuid] : []);
        return { text: `Logseq refused the change: ${detail}`, sentUuids: [], hiddenCount: 0 };
      }
    },
  };
}
