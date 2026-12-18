import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import { compareByOrder } from '../../../../core/src/graph/block-order.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import { ToolInputError } from '../tool-runner/index.ts';

export const MOVE_POSITIONS = ['before', 'after', 'first-child', 'last-child'] as const;
export type MovePosition = (typeof MOVE_POSITIONS)[number];

const CANNOT_LOCATE = 'The destination cannot be safely located. Read it again first.';

/**
 * Where the first moved block goes. Verified against Logseq DB 2.0.2 (2026-12-07):
 * `moveBlock(source, target, { before: false, children: false })` places the
 * block directly after `target`, and `{ before: false, children: true }` makes
 * it the first child of `target` (a block or a page). `before: true` is not
 * used: it moves the block to the start of the sibling list instead of before
 * the target, and with `children` it lands at the top level.
 */
export type Placement = { kind: 'after' | 'first-child'; uuid: string };

type MoveDestination = { block: GNode; position: MovePosition; movedIds: ReadonlySet<number> };

/** Just before a block is right after its previous sibling, or first under its parent. */
async function placementBefore(
  reader: GraphPort<GNode, PropertyInfo>,
  block: GNode & { pageId: number; parentId: number },
  { blocks, siblings }: { blocks: readonly GNode[]; siblings: readonly GNode[] },
): Promise<Placement> {
  const index = siblings.findIndex((sibling) => sibling.id === block.id);
  const previous = index > 0 ? siblings[index - 1] : undefined;
  if (previous?.uuid) return { kind: 'after', uuid: previous.uuid };

  const parent =
    block.parentId === block.pageId
      ? (await reader.byIds([block.pageId]))[0]
      : blocks.find((candidate) => candidate.id === block.parentId);
  if (!parent?.uuid) throw new ToolInputError(CANNOT_LOCATE);

  return { kind: 'first-child', uuid: parent.uuid };
}

/** Siblings and children include hidden blocks: positions must be real, though only UUIDs are used. */
export async function movePlacement(
  reader: GraphPort<GNode, PropertyInfo>,
  { block, position, movedIds }: MoveDestination,
): Promise<Placement> {
  const { uuid, pageId, parentId } = block;
  if (!uuid) throw new ToolInputError(CANNOT_LOCATE);
  if (position === 'after' || position === 'first-child') return { kind: position, uuid };
  if (pageId === null || parentId === null) throw new ToolInputError(CANNOT_LOCATE);

  const blocks = await reader.pageBlocks(pageId);
  const childrenOf = (id: number): GNode[] =>
    blocks
      .filter(
        (candidate) =>
          candidate.parentId === id && candidate.createdFromProperty === null && !movedIds.has(candidate.id),
      )
      .sort(compareByOrder);

  if (position === 'before') {
    return placementBefore(reader, { ...block, pageId, parentId }, { blocks, siblings: childrenOf(parentId) });
  }

  const last = childrenOf(block.id).at(-1);
  return last?.uuid ? { kind: 'after', uuid: last.uuid } : { kind: 'first-child', uuid };
}
