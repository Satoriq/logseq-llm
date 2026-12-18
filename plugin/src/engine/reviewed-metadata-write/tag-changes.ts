import type { GNode } from '../../../../core/src/graph/graph-entities.ts';
import { MAX_QUOTED_TEXT_CHARS } from '../../../../core/src/shared/text-limits.ts';
import type { ReviewedWritePorts } from '../reviewed-write/index.ts';
import { ToolInputError } from '../tool-runner/index.ts';

const TAG_NAME = /^[^#[\]()\n\r]{1,100}$/u;
const MAX_TAG_CANDIDATES = 100;

export type ExistingTag = { title: string; uuid: string; id: number };
/** A tag to add; one without a uuid does not exist yet and is created after approval. */
export type RequestedTag = { title: string; uuid: string | null };

/** Finds the tags a change names and refuses the ones only the user may touch. */
export class TagChanges {
  readonly #reader: ReviewedWritePorts['reader'];
  readonly #policy: ReviewedWritePorts['policy'];

  constructor({ reader, policy }: Pick<ReviewedWritePorts, 'reader' | 'policy'>) {
    this.#reader = reader;
    this.#policy = policy;
  }

  async toAdd(names: readonly string[]): Promise<RequestedTag[]> {
    const tags: RequestedTag[] = [];

    for (const name of names) {
      const tag = await this.#findAllowed(name, 'add');
      if (!tag) await this.#assertNoPageNamed(name);

      tags.push(tag ? { title: tag.title, uuid: tag.uuid } : { title: name, uuid: null });
    }

    return tags;
  }

  async toRemove(names: readonly string[]): Promise<ExistingTag[]> {
    const tags: ExistingTag[] = [];

    for (const name of names) {
      const tag = await this.#findAllowed(name, 'remove');
      if (!tag?.uuid) throw new ToolInputError(`There is no tag #${name}.`);

      tags.push({ title: tag.title, uuid: tag.uuid, id: tag.id });
    }

    return tags;
  }

  /**
   * Creates the tags that still do not exist. It checks again first: the user
   * may have made the name a page or tag while the card was open.
   */
  async ensureCreated(
    tags: readonly RequestedTag[],
    createTag: (title: string) => Promise<string>,
  ): Promise<{ title: string; uuid: string }[]> {
    const ready: { title: string; uuid: string }[] = [];

    for (const { title, uuid } of tags) {
      const existing = uuid ?? (await this.#uuidOfNewTag(title, createTag));
      if (!existing) throw new ToolInputError(`Logseq did not create #${title}.`);

      ready.push({ title, uuid: existing });
    }

    return ready;
  }

  async #uuidOfNewTag(title: string, createTag: (title: string) => Promise<string>): Promise<string | null> {
    const existing = await this.#find(title);
    if (existing) return existing.uuid;

    if (await this.#reader.pageByTitle(title)) {
      throw new ToolInputError(`A page named "${title}" appeared while the card was open.`);
    }

    return createTag(title);
  }

  async #find(name: string): Promise<GNode | null> {
    const lower = name.toLowerCase();
    const ids = (await this.#reader.searchTags(lower)).slice(0, MAX_TAG_CANDIDATES);
    const candidates = await this.#reader.byIds(ids);
    return (
      candidates.find(
        (candidate) => candidate.title.toLowerCase() === lower && candidate.ident?.includes('class/') === true,
      ) ?? null
    );
  }

  async #findAllowed(name: string, action: 'add' | 'remove'): Promise<GNode | null> {
    if (!TAG_NAME.test(name)) throw new ToolInputError(`"${name.slice(0, MAX_QUOTED_TEXT_CHARS)}" is not a tag name.`);

    const permission = this.#policy.tagWrite(name);

    if (permission === 'blocked' || (action === 'remove' && permission === 'add-only')) {
      throw new ToolInputError(
        `#${name} is one of the user's privacy tags. It can${permission === 'add-only' ? ' only be added' : ' only be changed by the user'}.`,
      );
    }

    const tag = await this.#find(name);

    if (tag?.ident?.startsWith('logseq.class/')) {
      throw new ToolInputError(`#${tag.title} is a Logseq built-in tag. For a task, set the status property instead.`);
    }

    return tag;
  }

  /** Logseq would make a second entity with the same title, and links would then point at it. */
  async #assertNoPageNamed(name: string): Promise<void> {
    const page = await this.#reader.pageByTitle(name);
    if (!page) return;

    throw new ToolInputError(
      `A page named "${page.title}" exists but isn't a tag. Ask the user to turn it into a tag first.`,
    );
  }
}
