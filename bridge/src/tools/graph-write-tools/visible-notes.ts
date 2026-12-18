import { chainOf, isPage } from '../../graph/graph-entities/index.ts';
import type { GNode } from '../../graph/graph-entities/index.ts';
import { isUuid } from '../../graph/graph-reader/index.ts';
import { isNoLessRestrictive, visibleTo } from '../../policy/privacy-policy/index.ts';
import { TOOL_ERROR } from '../../../../core/src/tools/tool-errors.ts';
import { ToolInputError } from '../tool-contracts/index.ts';
import type { ToolContext } from '../tool-contracts/index.ts';
import type { WriteToolDeps } from './types.ts';

/** A page or block with its ancestors, nearest first; the last one is the page. */
export type NoteEntry = { node: GNode; chain: GNode[] };

/** A tag/property can have a name too, but only a normal graph page is a valid page-write target. */
export function isRegularPage(node: GNode): boolean {
  return isPage(node) && node.name !== null && node.ident === null;
}

/** The notes one caller may see. Hidden and missing read the same, so a refusal says nothing about what's there. */
export class VisibleNotes {
  readonly #dependencies: Pick<WriteToolDeps, 'reader' | 'policy'>;
  readonly #locality: ToolContext['locality'];

  constructor(dependencies: Pick<WriteToolDeps, 'reader' | 'policy'>, locality: ToolContext['locality']) {
    this.#dependencies = dependencies;
    this.#locality = locality;
  }

  get reader(): WriteToolDeps['reader'] {
    return this.#dependencies.reader;
  }

  /** Read each time: the rules can change while a card waits. */
  get policy(): WriteToolDeps['policy'] {
    return this.#dependencies.policy;
  }

  canSee(node: GNode, chain: GNode[] = []): boolean {
    return visibleTo(this.policy.evaluate({ node, chain }).visibility, this.#locality);
  }

  /** Whether a cloud model could see it, whoever is asking now. */
  canCloudSee(node: GNode, chain: GNode[]): boolean {
    return visibleTo(this.policy.evaluate({ node, chain }).visibility, 'cloud');
  }

  /** True if the changed entry is at least as private as the current one. */
  keepsPrivacy(current: NoteEntry, changed: NoteEntry): boolean {
    return isNoLessRestrictive(this.policy.evaluate(changed).visibility, this.policy.evaluate(current).visibility);
  }

  /** One query for all of them. */
  async blocks(uuids: readonly string[]): Promise<NoteEntry[]> {
    for (const uuid of uuids) if (!isUuid(uuid)) throw new ToolInputError(TOOL_ERROR.blockUuid);
    const nodes = await this.reader.byUuids([...uuids]);

    return uuids.map((uuid) => {
      const node = nodes.find((candidateNode) => candidateNode.uuid?.toLowerCase() === uuid.toLowerCase());
      const missing = new ToolInputError(`No block with id ${uuid}.`);
      if (!node || node.createdFromProperty !== null || isPage(node)) throw missing;

      const chain = chainOf(node);
      if (!this.canSee(node, chain)) throw missing;

      return { node, chain };
    });
  }

  async block(uuid: string): Promise<NoteEntry> {
    return (await this.blocks([uuid]))[0] as NoteEntry;
  }

  async findPage(title: string): Promise<GNode | null> {
    const page = await this.reader.pageByTitle(title);
    return page && isRegularPage(page) && this.canSee(page) ? page : null;
  }

  async page(title: string): Promise<GNode> {
    const page = await this.findPage(title);
    if (!page) throw new ToolInputError(`No page named "${title}". (Use create_page first if it should be new.)`);

    return page;
  }

  /** The ids that are missing or can't be seen. */
  async hiddenNodeIds(ids: readonly number[]): Promise<Set<number>> {
    if (ids.length === 0) return new Set();

    const nodesById = new Map((await this.reader.byIds([...ids])).map((node) => [node.id, node]));

    return new Set(
      ids.filter((id) => {
        const node = nodesById.get(id);
        return !node || !this.canSee(node, chainOf(node));
      }),
    );
  }
}
