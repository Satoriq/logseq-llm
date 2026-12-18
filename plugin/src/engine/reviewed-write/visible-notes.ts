import { chainOf, isPage } from '../../../../core/src/graph/graph-entities.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import type { Locality } from '../../../../core/src/policy/privacy-policy.ts';
import { visibleTo } from '../privacy/index.ts';
import type { Policy } from '../privacy/index.ts';

/**
 * Finds the notes a write names, and only those its model may see. A hidden
 * note is reported like a missing one, so a tool cannot reveal that it exists.
 * Callers run their graph guard first.
 */
export class VisibleNotes {
  readonly #reader: GraphPort<GNode, PropertyInfo>;
  readonly #policy: Policy;

  constructor({ reader, policy }: { reader: GraphPort<GNode, PropertyInfo>; policy: Policy }) {
    this.#reader = reader;
    this.#policy = policy;
  }

  canSee(node: GNode, locality: Locality): boolean {
    const chain = isPage(node) ? [] : chainOf(node);
    return visibleTo(this.#policy.evaluate({ node, chain }).visibility, locality);
  }

  /** A page or an ordinary block; property values are never targets. */
  async node(uuid: string, locality: Locality): Promise<GNode | null> {
    const node = (await this.#reader.byUuids([uuid])).find(
      (candidate) => candidate.uuid?.toLowerCase() === uuid.toLowerCase(),
    );
    return node?.createdFromProperty === null && this.canSee(node, locality) ? node : null;
  }

  async block(uuid: string, locality: Locality): Promise<GNode | null> {
    const node = await this.node(uuid, locality);
    return node && !isPage(node) ? node : null;
  }

  async page(title: string, locality: Locality): Promise<GNode | null> {
    const page = await this.#reader.pageByTitle(title);
    return page && isPage(page) && this.canSee(page, locality) ? page : null;
  }
}
