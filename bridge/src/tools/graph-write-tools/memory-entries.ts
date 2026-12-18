import { chainOf } from '../../graph/graph-entities/index.ts';
import type { GNode } from '../../graph/graph-entities/index.ts';
import { ToolInputError } from '../tool-contracts/index.ts';
import type { VisibleNotes } from './visible-notes.ts';

/** A memory sits at the top level of the page (chain: page) or under a topic (chain: topic, page). */
const MAX_MEMORY_DEPTH = 2;

type MemoryPageBlocks = { title: string; page: GNode | null; blocks: readonly GNode[] };

export function isSameLine(first: string, second: string): boolean {
  return first.trim().toLowerCase() === second.trim().toLowerCase();
}

/**
 * The blocks of the memory page as one caller may see them. A top-level block with blocks under it
 * is a topic; everything else on the first two levels is a memory.
 */
export class MemoryEntries {
  readonly title: string;
  /** Null until the first memory creates it. */
  readonly page: GNode | null;
  readonly #notes: VisibleNotes;
  readonly #blocks: readonly GNode[];

  private constructor(notes: VisibleNotes, { title, page, blocks }: MemoryPageBlocks) {
    this.#notes = notes;
    this.title = page?.title ?? title;
    this.page = page;
    this.#blocks = blocks;
  }

  static async read(notes: VisibleNotes, title: string): Promise<MemoryEntries> {
    const page = await notes.reader.pageByTitle(title);
    if (!page) return new MemoryEntries(notes, { title, page: null, blocks: [] });

    if (!notes.canSee(page)) {
      throw new ToolInputError(
        `The memory page "${title}" is hidden by the user's privacy settings, so nothing can be saved there.`,
      );
    }

    const blocks = await notes.reader.pageBlocksWithChains(page.id);
    const ownBlocks = blocks.filter((block) => block.createdFromProperty === null);
    return new MemoryEntries(notes, { title, page, blocks: ownBlocks });
  }

  hasChildren(node: GNode): boolean {
    return this.#blocks.some((block) => block.parentId === node.id);
  }

  /** A top-level block this caller can see, by its text. A hidden one is never mentioned, so a new one is made. */
  topic(name: string): GNode | null {
    return this.#visible().find((block) => block.parentId === this.page?.id && isSameLine(block.title, name)) ?? null;
  }

  has(text: string): boolean {
    return this.#visible().some((block) => isSameLine(block.title, text));
  }

  /** The memory with this id. Anything else on the page, or elsewhere in the graph, is refused. */
  async require(uuid: string): Promise<GNode> {
    const { node, chain } = await this.#notes.block(uuid);

    if (!this.page || chain.length > MAX_MEMORY_DEPTH || chain.at(-1)?.id !== this.page.id) {
      throw new ToolInputError(`${uuid} isn't a memory on the page "${this.title}". Use read_memory for the ids.`);
    }

    if (this.hasChildren(node)) {
      throw new ToolInputError(`${uuid} is a topic heading. Only the memories under it can be changed or forgotten.`);
    }

    return node;
  }

  #visible(): GNode[] {
    return this.#blocks.filter((block) => this.#notes.canSee(block, chainOf(block)));
  }
}
