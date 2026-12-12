import { chainOf, isPage } from '../../../../core/src/graph/graph-entities.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { AuditPort } from '../../../../core/src/contracts/audit.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import { visibleTo } from '../privacy/index.ts';
import type { Policy } from '../privacy/index.ts';
import { ToolInputError } from '../tool-runner/index.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../tool-runner/index.ts';

const MAX_BLOCKS = 20;

export type SdkBlockStructureEditor = {
  removeBlock(uuid: string): Promise<void>;
  moveBlock(sourceUuid: string, targetUuid: string, options: { before: boolean; children: boolean }): Promise<void>;
};

export type PluginEngineReviewedBlockStructureWriteOptions = {
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  ensureGraph: () => Promise<void>;
  editor: SdkBlockStructureEditor;
  audit: AuditPort;
  resolveBlockRef(reference: string, context: ToolContext): string;
};

function oneLine(text: string): string {
  const normalized = text.replace(/[\r\n]+/gu, ' ').trim();
  return normalized.length <= 200 ? normalized : normalized.slice(0, 200) + '…';
}

function wasAborted(context: ToolContext, signal?: AbortSignal): boolean {
  return context.signal?.aborted === true || signal?.aborted === true;
}

function outlineOrder(first: GNode, second: GNode): number {
  return first.order < second.order ? -1 : first.order > second.order ? 1 : first.id - second.id;
}

/**
 * Where the first moved block goes. Verified against Logseq DB 2.0.2 (2026-12-07):
 * `moveBlock(source, target, { before: false, children: false })` places the
 * block directly after `target`, and `{ before: false, children: true }` makes
 * it the first child of `target` (a block or a page). `before: true` is not
 * used: it moves the block to the start of the sibling list instead of before
 * the target, and with `children` it lands at the top level.
 */
type Placement = { kind: 'after'; anchor: string } | { kind: 'first-child'; parent: string };

/** SDK-backed destructive/move tools restricted to opaque visible block references. */
export function pluginEngineReviewedBlockStructureWriteTools(options: PluginEngineReviewedBlockStructureWriteOptions): ToolDef[] {
  if (!options?.reader || !options.policy || typeof options.ensureGraph !== 'function' || !options.editor || typeof options.editor.removeBlock !== 'function' || typeof options.editor.moveBlock !== 'function' || !options.audit || typeof options.resolveBlockRef !== 'function') {
    throw new Error('plugin-engine reviewed block structure writes require reader, policy, graph guard, SDK editor, audit, and block references');
  }
  const target = async (uuid: string, context: ToolContext): Promise<GNode> => {
    await options.ensureGraph();
    const node = (await options.reader.byUuids([uuid])).find((candidate) => candidate.uuid?.toLowerCase() === uuid.toLowerCase());
    if (!node || isPage(node) || node.createdFromProperty !== null || !visibleTo(options.policy.evaluate({ node, chain: chainOf(node) }).visibility, context.locality)) {
      throw new ToolInputError('A selected block is unavailable. Read it again first.');
    }
    return node;
  };
  const targets = async (references: unknown, context: ToolContext): Promise<GNode[]> => {
    if (!Array.isArray(references) || references.length === 0 || references.length > MAX_BLOCKS) throw new ToolInputError(`"block_refs" must contain 1 to ${MAX_BLOCKS} opaque block references`);
    const uuids = new Map<string, string>();
    for (const reference of references) {
      if (typeof reference !== 'string' || reference.length > 64) throw new ToolInputError('"block_refs" must contain opaque block references');
      const uuid = options.resolveBlockRef(reference, context).toLowerCase();
      uuids.set(uuid, uuid);
    }
    const found = await Promise.all([...uuids.values()].map((uuid) => target(uuid, context)));
    return found.filter((node, index) => !found.some((other, otherIndex) => otherIndex !== index && chainOf(node).some((ancestor) => ancestor.id === other.id)));
  };
  const record = async (context: ToolContext, tool: string, view: Parameters<NonNullable<ToolContext['resolved']>>[0], outcome: 'applied' | 'rejected' | 'failed' | 'aborted', detail: string, nodes: readonly GNode[]): Promise<void> => {
    context.resolved?.(view, outcome, detail);
    await options.audit.record({
      kind: 'write',
      chatId: context.chatId ?? 'plugin',
      ...(context.turnId === undefined ? {} : { turnId: context.turnId }),
      tool,
      outcome,
      targetUuids: nodes.flatMap((node) => (node.uuid ? [node.uuid] : [])),
      locality: context.locality,
    });
  };
  /** Siblings and children include hidden blocks: positions must be real, though only UUIDs are used. */
  const placementFor = async (destination: GNode, position: 'before' | 'after' | 'first-child' | 'last-child', sourceIds: ReadonlySet<number>): Promise<Placement> => {
    if (!destination.uuid) throw new ToolInputError('The destination cannot be safely located. Read it again first.');
    if (position === 'after') return { kind: 'after', anchor: destination.uuid };
    if (position === 'first-child') return { kind: 'first-child', parent: destination.uuid };
    if (destination.pageId === null || destination.parentId === null) throw new ToolInputError('The destination cannot be safely located. Read it again first.');
    const blocks = await options.reader.pageBlocks(destination.pageId);
    const childrenOf = (parentId: number): GNode[] => blocks.filter((block) => block.parentId === parentId && block.createdFromProperty === null && !sourceIds.has(block.id)).sort(outlineOrder);
    if (position === 'last-child') {
      const last = childrenOf(destination.id).at(-1);
      return last?.uuid ? { kind: 'after', anchor: last.uuid } : { kind: 'first-child', parent: destination.uuid };
    }
    const siblings = childrenOf(destination.parentId);
    const index = siblings.findIndex((block) => block.id === destination.id);
    const previous = index > 0 ? siblings[index - 1] : undefined;
    if (previous?.uuid) return { kind: 'after', anchor: previous.uuid };
    const parentUuid = destination.parentId === destination.pageId
      ? (await options.reader.byIds([destination.pageId]))[0]?.uuid ?? null
      : blocks.find((block) => block.id === destination.parentId)?.uuid ?? null;
    if (!parentUuid) throw new ToolInputError('The destination cannot be safely located. Read it again first.');
    return { kind: 'first-child', parent: parentUuid };
  };
  const approval = (context: ToolContext): NonNullable<ToolContext['approve']> => {
    if (!context.approve) throw new ToolInputError('Writes need the Logseq AI panel, where you approve them.');
    return context.approve;
  };

  const removeBlocks: ToolDef = {
    name: 'remove_blocks',
    kind: 'write',
    chatOnly: true,
    description: 'Propose deleting visible blocks and their children. Use only opaque block references from this turn. The user must approve it.',
    inputSchema: { type: 'object', properties: { block_refs: { type: 'array', minItems: 1, maxItems: MAX_BLOCKS, items: { type: 'string' } } }, required: ['block_refs'], additionalProperties: false },
    label: () => 'proposing block deletion',
    run: async (args, context): Promise<ToolOutput> => {
      if (Object.keys(args).some((key) => key !== 'block_refs')) throw new ToolInputError('native remove_blocks only accepts "block_refs"');
      const selected = await targets(args.block_refs, context);
      const { view, decision } = await approval(context)({
        tool: 'remove_blocks',
        title: `Delete ${selected.length} block${selected.length === 1 ? '' : 's'}?`,
        target: selected.length === 1 ? 'one visible block and its children' : `${selected.length} visible blocks and their children`,
        body: { kind: 'remove', text: selected.map((node) => oneLine(node.title)).join('\n') },
        warnings: ['Deleting a block also deletes every child below it.'],
        alwaysAsk: true,
      });
      if (decision.decision !== 'apply' || wasAborted(context, decision.signal)) {
        const outcome = decision.reason === 'aborted' || wasAborted(context, decision.signal) ? 'aborted' : 'rejected';
        await record(context, 'remove_blocks', view, outcome, 'nothing applied', selected);
        return { text: `The user ${outcome === 'aborted' ? 'aborted' : 'rejected'} this deletion; nothing was changed.`, sentUuids: [], hiddenCount: 0 };
      }
      let completed = 0;
      try {
        for (const node of selected) {
          if (wasAborted(context, decision.signal)) {
            await record(context, 'remove_blocks', view, 'aborted', `${completed} of ${selected.length} blocks`, selected);
            return { text: `The user aborted this deletion after ${completed} block${completed === 1 ? '' : 's'}; the rest were not changed.`, sentUuids: [], hiddenCount: 0 };
          }
          if (!node.uuid) throw new ToolInputError('A selected block cannot be safely deleted.');
          const current = await target(node.uuid, context);
          if (current.id !== node.id || current.title !== node.title) throw new ToolInputError('A selected block changed while approval was open. Read it again first.');
          await options.editor.removeBlock(node.uuid);
          completed += 1;
          context.progress?.(view, completed, selected.length);
        }
        await record(context, 'remove_blocks', view, 'applied', `${completed} blocks`, selected);
        return { text: `Applied: deleted ${completed} block${completed === 1 ? '' : 's'}.`, sentUuids: [], hiddenCount: 0 };
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'Logseq refused the deletion';
        await record(context, 'remove_blocks', view, 'failed', detail.slice(0, 500), selected);
        return { text: `Logseq refused the deletion after ${completed} block${completed === 1 ? '' : 's'}: ${detail}`, sentUuids: [], hiddenCount: 0 };
      }
    },
  };

  const moveBlocks: ToolDef = {
    name: 'move_blocks',
    kind: 'write',
    chatOnly: true,
    description: 'Propose moving visible blocks relative to another visible block from this turn. The user must approve it.',
    inputSchema: {
      type: 'object',
      properties: {
        block_refs: { type: 'array', minItems: 1, maxItems: MAX_BLOCKS, items: { type: 'string' } },
        target_ref: { type: 'string' },
        position: { type: 'string', enum: ['before', 'after', 'first-child', 'last-child'] },
      },
      required: ['block_refs', 'target_ref', 'position'],
      additionalProperties: false,
    },
    label: () => 'proposing a block move',
    run: async (args, context): Promise<ToolOutput> => {
      if (Object.keys(args).some((key) => key !== 'block_refs' && key !== 'target_ref' && key !== 'position')) throw new ToolInputError('native move_blocks accepts only block_refs, target_ref, and position');
      const selected = await targets(args.block_refs, context);
      if (typeof args.target_ref !== 'string' || args.target_ref.length > 64) throw new ToolInputError('"target_ref" must be an opaque block reference');
      const targetUuid = options.resolveBlockRef(args.target_ref, context);
      const destination = await target(targetUuid, context);
      if (typeof args.position !== 'string' || !['before', 'after', 'first-child', 'last-child'].includes(args.position)) throw new ToolInputError('"position" must be before, after, first-child, or last-child');
      const sourceIds = new Set(selected.map((node) => node.id));
      if (sourceIds.has(destination.id) || chainOf(destination).some((ancestor) => sourceIds.has(ancestor.id))) throw new ToolInputError('A block cannot be moved into itself or one of its children.');
      const position = args.position as 'before' | 'after' | 'first-child' | 'last-child';
      const { view, decision } = await approval(context)({
        tool: 'move_blocks',
        title: `Move ${selected.length} block${selected.length === 1 ? '' : 's'}?`,
        target: `the visible destination block, ${args.position.replace('-', ' ')}`,
        body: { kind: 'text', text: selected.map((node) => oneLine(node.title)).join('\n') },
        warnings: [],
        alwaysAsk: true,
      });
      const auditedNodes = [...selected, destination];
      if (decision.decision !== 'apply' || wasAborted(context, decision.signal)) {
        const outcome = decision.reason === 'aborted' || wasAborted(context, decision.signal) ? 'aborted' : 'rejected';
        await record(context, 'move_blocks', view, outcome, 'nothing applied', auditedNodes);
        return { text: `The user ${outcome === 'aborted' ? 'aborted' : 'rejected'} this move; nothing was changed.`, sentUuids: [], hiddenCount: 0 };
      }
      let completed = 0;
      try {
        // Placement comes from the live outline after approval, so a sibling
        // added meanwhile is respected. Each later block follows the previous one.
        const placement = await placementFor(destination, position, sourceIds);
        let previousMoved: string | null = null;
        for (const node of selected) {
          if (wasAborted(context, decision.signal)) {
            await record(context, 'move_blocks', view, 'aborted', `${completed} of ${selected.length} blocks`, auditedNodes);
            return { text: `The user aborted this move after ${completed} block${completed === 1 ? '' : 's'}; the rest were not changed.`, sentUuids: [], hiddenCount: 0 };
          }
          if (!node.uuid || !destination.uuid) throw new ToolInputError('A selected block cannot be safely moved.');
          const [current, currentDestination] = await Promise.all([target(node.uuid, context), target(destination.uuid, context)]);
          if (current.id !== node.id || current.title !== node.title || currentDestination.id !== destination.id) throw new ToolInputError('A selected block changed while approval was open. Read it again first.');
          if (previousMoved) await options.editor.moveBlock(node.uuid, previousMoved, { before: false, children: false });
          else if (placement.kind === 'after') await options.editor.moveBlock(node.uuid, placement.anchor, { before: false, children: false });
          else await options.editor.moveBlock(node.uuid, placement.parent, { before: false, children: true });
          previousMoved = node.uuid;
          completed += 1;
          context.progress?.(view, completed, selected.length);
        }
        await record(context, 'move_blocks', view, 'applied', `${completed} blocks`, auditedNodes);
        return { text: `Applied: moved ${completed} block${completed === 1 ? '' : 's'}.`, sentUuids: [], hiddenCount: 0 };
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'Logseq refused the move';
        await record(context, 'move_blocks', view, 'failed', detail.slice(0, 500), auditedNodes);
        return { text: `Logseq refused the move after ${completed} block${completed === 1 ? '' : 's'}: ${detail}`, sentUuids: [], hiddenCount: 0 };
      }
    },
  };

  return [removeBlocks, moveBlocks];
}
