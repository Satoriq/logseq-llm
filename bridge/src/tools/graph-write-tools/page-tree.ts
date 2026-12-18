import type { GNode } from '../../graph/graph-entities/index.ts';
import { compareByOrder } from '../../../../core/src/graph/block-order.ts';
import type { WriteToolDeps } from './types.ts';
import type { NoteEntry, VisibleNotes } from './visible-notes.ts';

export type TreeEntry = NoteEntry & { depth: number };

/** Every ordinary block of one page, in page order, built from one flat read. */
export class PageTree {
  readonly #childrenByParentId = new Map<number, GNode[]>();

  private constructor(blocks: readonly GNode[]) {
    for (const block of blocks) {
      if (block.parentId === null) continue;

      const siblings = this.#childrenByParentId.get(block.parentId);
      if (siblings) siblings.push(block);
      else this.#childrenByParentId.set(block.parentId, [block]);
    }

    for (const siblings of this.#childrenByParentId.values()) siblings.sort(compareByOrder);
  }

  /** Includes blocks a model may not currently see; callers check each one. */
  static async read(reader: WriteToolDeps['reader'], pageId: number): Promise<PageTree> {
    return new PageTree((await reader.pageBlocks(pageId)).filter((block) => block.createdFromProperty === null));
  }

  /** Everything under a block or page, depth first, each with its complete chain. */
  descendants({ node, chain }: NoteEntry, depth = 1): TreeEntry[] {
    const childChain = [node, ...chain];

    return (this.#childrenByParentId.get(node.id) ?? []).flatMap((child) => [
      { node: child, chain: childChain, depth },
      ...this.descendants({ node: child, chain: childChain }, depth + 1),
    ]);
  }
}

/** What deleting a block or page removes, as card lines. */
export type DeletionPreview = { lines: string[]; nodes: GNode[]; hiddenCount: number };

/** The card belongs to the user, not the model, so it shows every block that will go. */
export function previewDeletion(notes: VisibleNotes, tree: PageTree, root: NoteEntry): DeletionPreview {
  const below = tree.descendants(root);

  return {
    lines: [`- ${root.node.title}`, ...below.map(({ node, depth }) => `${'  '.repeat(depth)}- ${node.title}`)],
    nodes: [root.node, ...below.map(({ node }) => node)],
    hiddenCount: below.filter(({ node, chain }) => !notes.canSee(node, chain)).length,
  };
}

/** The warning keeps an otherwise automatic delete reviewable. */
export function hiddenDeletionWarnings(hiddenCount: number): string[] {
  return hiddenCount > 0 ? [`Also deletes ${hiddenCount} block(s) that this AI can't see.`] : [];
}
