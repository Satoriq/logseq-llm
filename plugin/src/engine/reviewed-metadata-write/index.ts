import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import type { GNode } from '../../../../core/src/graph/graph-entities.ts';
import { plural } from '../../../../core/src/shared/text-format.ts';

import { hasMethods, hasWritePorts, runReviewedWrite, VisibleNotes, WriteStopped } from '../reviewed-write/index.ts';
import type { ReviewedWrite, ReviewedWritePorts } from '../reviewed-write/index.ts';
import { metadataPreview } from './metadata-preview.ts';
import type { MetadataChange, MetadataTarget } from './metadata-preview.ts';
import { MAX_METADATA_BLOCKS, MAX_METADATA_PAGES, parseMetadataRequest } from './metadata-request.ts';
import type { MetadataRequest } from './metadata-request.ts';
import { PropertyChanges } from './property-changes.ts';
import { METADATA_TEXT } from './reviewed-metadata-write-constants.ts';
import { TagChanges } from './tag-changes.ts';
import type { RequestedTag } from './tag-changes.ts';
import { ToolInputError } from '../tool-runner/index.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../tool-runner/index.ts';
import { MAX_PAGE_TITLE_CHARS } from '../../../../core/src/shared/text-limits.ts';
import { PAGE_LINK_WRAPPER, WHITESPACE_RUN } from '../../../../core/src/shared/text-patterns.ts';

const MAX_CARD_LINE_CHARS = 60;
const MAX_BLOCK_REF_CHARS = 64;

const EDITOR_METHODS: (keyof SdkMetadataEditor)[] = [
  'upsertBlockProperty',
  'removeBlockProperty',
  'addBlockTag',
  'removeBlockTag',
  'createTag',
];

export type SdkMetadataEditor = {
  upsertBlockProperty(uuid: string, property: string, value: string | number | boolean): Promise<void>;
  removeBlockProperty(uuid: string, property: string): Promise<void>;
  addBlockTag(uuid: string, tagUuid: string): Promise<void>;
  removeBlockTag(uuid: string, tagUuid: string): Promise<void>;
  /** Makes a real (user) tag and returns its uuid. */
  createTag(title: string): Promise<string>;
};

export type PluginEngineReviewedMetadataWriteOptions = ReviewedWritePorts & {
  editor: SdkMetadataEditor;
  resolveBlockRef(reference: string, context: ToolContext): string;
};

function shortText(text: string): string {
  const line = text.replace(WHITESPACE_RUN, ' ').trim();
  return line.length > MAX_CARD_LINE_CHARS ? `${line.slice(0, MAX_CARD_LINE_CHARS - 1)}…` : line || '(empty block)';
}

function assertNoRepeatedProperty({ sets, removals }: MetadataChange): void {
  const idents = [...sets.map((set) => set.info), ...removals].map((info) => info.ident);
  if (new Set(idents).size !== idents.length) throw new ToolInputError('A property is listed twice.');
}

function assertNoRepeatedTarget(targets: readonly MetadataTarget[]): void {
  const seen = new Set<number>();

  for (const target of targets) {
    if (seen.has(target.node.id)) throw new ToolInputError(`${target.label} is listed twice.`);

    seen.add(target.node.id);
  }
}

function newTagWarnings(tags: readonly RequestedTag[]): string[] {
  const created = tags.filter((tag) => tag.uuid === null).map((tag) => `#${tag.title}`);
  return created.length === 0 ? [] : [`Creates the new ${plural(created.length, 'tag')} ${created.join(', ')}.`];
}

class MetadataWrites {
  readonly #options: PluginEngineReviewedMetadataWriteOptions;
  readonly #notes: VisibleNotes;
  readonly #tags: TagChanges;
  readonly #properties: PropertyChanges;

  constructor(options: PluginEngineReviewedMetadataWriteOptions) {
    this.#options = options;
    this.#notes = new VisibleNotes(options);
    this.#tags = new TagChanges(options);
    this.#properties = new PropertyChanges(options, this.#notes);
  }

  async run(args: Record<string, unknown>, context: ToolContext): Promise<ToolOutput> {
    const request = parseMetadataRequest(args);
    await this.#options.ensureGraph();
    const targets = await this.#targets(request, context);
    const change: MetadataChange = {
      addedTags: await this.#tags.toAdd(request.addTags),
      removedTags: await this.#tags.toRemove(request.removeTags),
      sets: await this.#properties.toSet(request.setProperties, context.locality),
      removals: await this.#properties.toRemove(request.removeProperties),
    };
    assertNoRepeatedProperty(change);
    const [onlyLabel] = targets.length === 1 ? targets.map((target) => target.label) : [];
    return runReviewedWrite(context, this.#options.audit, {
      tool: 'update_tags_and_properties',
      noun: 'change',
      card: {
        title: onlyLabel ? METADATA_TEXT.oneTitle : `Change tags or properties on ${targets.length} items?`,
        target: onlyLabel ?? `${targets.length} privacy-visible blocks and pages`,
        body: metadataPreview(targets, change),
        warnings: newTagWarnings(change.addedTags),
      },
      targetUuids: targets.flatMap((target) => (target.node.uuid ? [target.node.uuid] : [])),
      ...this.#applySteps(targets, change, context),
    });
  }

  async #targets({ blockRefs, pageTitles }: MetadataRequest, context: ToolContext): Promise<MetadataTarget[]> {
    const targets = [
      ...(await Promise.all(blockRefs.map((reference) => this.#blockTarget(reference, context)))),
      ...(await Promise.all(pageTitles.map((title) => this.#pageTarget(title, context)))),
    ];
    assertNoRepeatedTarget(targets);
    return targets;
  }

  async #blockTarget(reference: unknown, context: ToolContext): Promise<MetadataTarget> {
    if (typeof reference !== 'string' || reference.length > MAX_BLOCK_REF_CHARS) {
      throw new ToolInputError('"blocks" holds block_ref values from get_page');
    }

    const node = await this.#notes.block(this.#options.resolveBlockRef(reference, context), context.locality);
    if (!node) throw new ToolInputError(`The block ${reference} is unavailable. Read its page again first.`);

    return { node, label: shortText(node.title) };
  }

  async #pageTarget(raw: unknown, context: ToolContext): Promise<MetadataTarget> {
    const title = typeof raw === 'string' ? raw.trim().replace(PAGE_LINK_WRAPPER, '$1').trim() : '';
    const isUsable = title !== '' && title.length <= MAX_PAGE_TITLE_CHARS;
    const node = isUsable ? await this.#notes.page(title, context.locality) : null;
    if (!node) throw new ToolInputError(`There is no page "${title}" you can see.`);

    return { node, label: `[[${node.title}]]` };
  }

  #applySteps(
    targets: readonly MetadataTarget[],
    change: MetadataChange,
    context: ToolContext,
  ): Required<Pick<ReviewedWrite, 'apply' | 'refused'>> {
    const total = targets.length;
    let done = 0;
    const stopped = (): WriteStopped =>
      new WriteStopped(
        `${done} of ${total} items changed, then the user stopped it.`,
        `${done} of ${total} changed; stopped`,
      );

    const apply: ReviewedWrite['apply'] = async (approved) => {
      try {
        await this.#options.ensureGraph();
        const addedTags = await this.#tags.ensureCreated(change.addedTags, (title) =>
          this.#options.editor.createTag(title),
        );

        for (const target of targets) {
          if (approved.isStopped()) throw stopped();

          await this.#changeTarget(await this.#freshNode(target, context), { ...change, addedTags });
          done += 1;
          approved.progress(done, total);
        }
      } catch (error) {
        throw approved.isStopped() ? stopped() : error;
      }

      const items = `${total} ${plural(total, 'item')}`;
      return { detail: items, text: `Applied to ${items}.` };
    };

    return {
      apply,
      refused: (detail) => ({
        detail: `${done} of ${total} changed; ${detail}`,
        text: `${done} of ${total} items changed, then Logseq refused: ${detail}.`,
      }),
    };
  }

  async #freshNode(target: MetadataTarget, context: ToolContext): Promise<GNode & { uuid: string }> {
    const [fresh] = await this.#options.reader.byIds([target.node.id]);

    if (!fresh?.uuid || !this.#notes.canSee(fresh, context.locality)) {
      throw new ToolInputError(`${target.label} changed or was hidden while the card was open.`);
    }

    return { ...fresh, uuid: fresh.uuid };
  }

  async #changeTarget(
    node: GNode & { uuid: string },
    change: Omit<MetadataChange, 'addedTags'> & { addedTags: { title: string; uuid: string }[] },
  ): Promise<void> {
    const { editor } = this.#options;

    for (const tag of change.addedTags) {
      const isPresent = node.tags.some((existing) => existing.title.toLowerCase() === tag.title.toLowerCase());
      if (!isPresent) await editor.addBlockTag(node.uuid, tag.uuid);
    }

    for (const tag of change.removedTags) {
      if (node.tags.some((existing) => existing.id === tag.id)) await editor.removeBlockTag(node.uuid, tag.uuid);
    }

    for (const set of change.sets) await editor.upsertBlockProperty(node.uuid, set.info.ident, set.value);

    for (const info of change.removals) {
      const isPresent = node.properties.some((entry) => entry.info.ident === info.ident);
      if (isPresent) await editor.removeBlockProperty(node.uuid, info.ident);
    }
  }
}

/**
 * One reviewed card that adds or removes tags and sets or removes properties on many blocks
 * and pages at once (the browser twin of the Bridge's update_blocks and update_page). It
 * replaces four single-block tools, so a small model with a 1,536-token prompt pays for one
 * schema. Privacy: privacy tags only as the policy allows (#private add-only), privacy
 * properties and publishing settings never, and only blocks and pages this model may see.
 * A new tag name becomes a real tag after approval (Logseq's createPage with class: true).
 */
export function pluginEngineReviewedMetadataWriteTool(options: PluginEngineReviewedMetadataWriteOptions): ToolDef {
  if (
    !hasWritePorts(options) ||
    !hasMethods(options.editor, EDITOR_METHODS) ||
    !hasMethods(options, ['resolveBlockRef'])
  ) {
    throw new Error(
      'plugin-engine reviewed metadata writes require reader, policy, graph guard, SDK editor, audit, and block references',
    );
  }

  const writes = new MetadataWrites(options);
  return {
    name: 'update_tags_and_properties',
    kind: 'write',
    chatOnly: true,
    description:
      'Propose one change for many blocks and/or pages at once: add or remove tags, set or remove properties. One card for the user to approve. ' +
      'blocks: block_ref values from get_page. pages: exact page titles. A tag that does not exist yet is created. ' +
      'Property values: numbers, true/false, YYYY-MM-DD (that journal page must exist), an existing page title for page properties, a full URL; status takes Backlog, Todo, Doing, In Review, Done or Canceled.',
    inputSchema: objectInput({
      blocks: { type: 'array', items: { type: 'string' }, maxItems: MAX_METADATA_BLOCKS },
      pages: { type: 'array', items: { type: 'string' }, maxItems: MAX_METADATA_PAGES },
      add_tags: { type: 'array', items: { type: 'string' } },
      remove_tags: { type: 'array', items: { type: 'string' } },
      set_properties: { type: 'object' },
      remove_properties: { type: 'array', items: { type: 'string' } },
    }),
    label: ({ blocks, pages }) => {
      const count = (Array.isArray(blocks) ? blocks.length : 0) + (Array.isArray(pages) ? pages.length : 0);
      return count > 1 ? `proposing tag and property changes on ${count} items` : 'proposing a tag or property change';
    },
    run: (args, context) => writes.run(args, context),
  };
}
