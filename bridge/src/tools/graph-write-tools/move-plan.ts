import { isPage } from '../../graph/graph-entities/index.ts';
import type { GNode } from '../../graph/graph-entities/index.ts';
import { isUuid } from '../../graph/graph-reader/index.ts';
import { TOOL_ERROR } from '../../../../core/src/tools/tool-errors.ts';
import { argString, ToolInputError } from '../tool-contracts/index.ts';
import { MAX_MOVES } from './graph-write-tools-constants.ts';
import { readDestination, readPosition, type PlaceInput } from './insert-place.ts';
import { PageTree } from './page-tree.ts';
import { isRegularPage, type NoteEntry, type VisibleNotes } from './visible-notes.ts';

type MoveInput = PlaceInput & { uuid: string };

export type MovePlan = {
  input: MoveInput;
  node: GNode;
  sourcePage: GNode;
  destinationPage: GNode;
  /** The destination block; absent when moving to a page. */
  anchor?: GNode;
  /** The moved block and everything under it. */
  movedNodes: GNode[];
};

/** `chain` is the moved block's new ancestors, nearest first. */
type Destination = { page: GNode; anchor?: GNode; chain: GNode[] };

function readMove(rawMove: unknown): MoveInput {
  if (rawMove === null || typeof rawMove !== 'object' || Array.isArray(rawMove)) {
    throw new ToolInputError('each move must be an object');
  }

  const moveArguments = rawMove as Record<string, unknown>;
  const uuid = argString(moveArguments, 'uuid', { required: true, max: 64 }).toLowerCase();
  if (!isUuid(uuid)) throw new ToolInputError(TOOL_ERROR.blockUuid);

  const { page, parentUuid } = readDestination(moveArguments, 'each move needs');
  if (parentUuid !== undefined && !isUuid(parentUuid)) throw new ToolInputError('"parent_uuid" must be a block uuid');

  const position = readPosition(moveArguments, parentUuid !== undefined);
  return { uuid, position, ...(page === undefined ? { parentUuid: parentUuid?.toLowerCase() as string } : { page }) };
}

export function readMoves(rawMoves: unknown): MoveInput[] {
  if (!Array.isArray(rawMoves) || rawMoves.length === 0 || rawMoves.length > MAX_MOVES) {
    throw new ToolInputError('"moves" must be a list of 1 to 50 moves');
  }

  const movesByUuid = new Map<string, MoveInput>();

  for (const rawMove of rawMoves) {
    const move = readMove(rawMove);
    if (movesByUuid.has(move.uuid)) throw new ToolInputError(`block ${move.uuid} is moved twice`);

    movesByUuid.set(move.uuid, move);
  }

  return [...movesByUuid.values()];
}

async function resolveDestination(notes: VisibleNotes, input: MoveInput): Promise<Destination> {
  if (input.page !== undefined) {
    const page = await notes.page(input.page);
    return { page, chain: [page] };
  }

  const { node: anchor, chain } = await notes.block(input.parentUuid as string);
  // "after" means a sibling of the anchor, not a child of it.
  return { page: chain.at(-1) as GNode, anchor, chain: input.position === 'after' ? chain : [anchor, ...chain] };
}

/** The entry as it would be after the move: the moved block's old ancestors replaced by the new ones. */
function entryAfterMove(entry: NoteEntry, movedRoot: GNode, { page, chain }: Destination): NoteEntry {
  const onDestinationPage = (node: GNode): GNode => (isPage(node) ? node : { ...node, pageId: page.id });
  const rootIndex = entry.chain.findIndex((ancestor) => ancestor.id === movedRoot.id);
  const movedAncestors = entry.chain.slice(0, rootIndex + 1);
  return { node: onDestinationPage(entry.node), chain: [...movedAncestors, ...chain].map(onDestinationPage) };
}

/**
 * Check every moved node under its current and proposed parent chain. This catches a move that
 * would remove a restrictive parent/page tag and make a formerly local-only child cloud-visible.
 */
async function planMove(notes: VisibleNotes, input: MoveInput): Promise<MovePlan> {
  const root = await notes.block(input.uuid);
  const sourcePage = root.chain.at(-1);
  if (!sourcePage || !isRegularPage(sourcePage)) throw new ToolInputError(`No block with id ${input.uuid}.`);

  const destination = await resolveDestination(notes, input);
  const tree = await PageTree.read(notes.reader, sourcePage.id);
  const movedEntries: NoteEntry[] = [root, ...tree.descendants(root)];
  const { page: destinationPage, anchor } = destination;

  if (anchor && movedEntries.some(({ node }) => node.id === anchor.id)) {
    throw new ToolInputError('A block cannot be moved into or after itself or one of its descendants.');
  }

  for (const entry of movedEntries) {
    if (!notes.canSee(entry.node, entry.chain)) {
      throw new ToolInputError(
        'This move includes a descendant this AI cannot see, so it cannot safely move the subtree.',
      );
    }

    if (!notes.keepsPrivacy(entry, entryAfterMove(entry, root.node, destination))) {
      throw new ToolInputError(
        'This move would loosen the privacy scope of a block or descendant, so it is not allowed.',
      );
    }
  }

  return {
    input,
    node: root.node,
    sourcePage,
    destinationPage,
    ...(anchor ? { anchor } : {}),
    movedNodes: movedEntries.map(({ node }) => node),
  };
}

export async function planMoves(notes: VisibleNotes, inputs: readonly MoveInput[]): Promise<MovePlan[]> {
  const plans: MovePlan[] = [];
  for (const input of inputs) plans.push(await planMove(notes, input));

  return plans;
}

/** Refuses moves that depend on each other, whose result would depend on the order. */
export function requireIndependentMoves(plans: readonly MovePlan[]): void {
  const movedNodeIds = new Set<number>();

  for (const { movedNodes } of plans) {
    if (movedNodes.some((node) => movedNodeIds.has(node.id))) {
      throw new ToolInputError('One selected block is inside another selected block. Move only the outer block.');
    }

    for (const node of movedNodes) movedNodeIds.add(node.id);
  }

  if (plans.some(({ anchor }) => anchor && movedNodeIds.has(anchor.id))) {
    throw new ToolInputError(
      'A move cannot use another block being moved as its destination. Move that block first, then read the page again.',
    );
  }
}

/** True if both plans move the same blocks to the same places. */
export function areSameMoves(plans: readonly MovePlan[], laterPlans: readonly MovePlan[]): boolean {
  return laterPlans.every((later, index) => {
    const plan = plans[index];
    return (
      later.node.id === plan?.node.id &&
      later.destinationPage.id === plan.destinationPage.id &&
      later.anchor?.id === plan.anchor?.id
    );
  });
}
