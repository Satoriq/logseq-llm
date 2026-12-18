import { chainOf } from '../../graph/graph-entities/index.ts';
import type { GNode, PropertyInfo } from '../../graph/graph-entities/index.ts';
import { CARRIAGE_RETURN_LINE_BREAK } from '../../../../core/src/shared/text-patterns.ts';
import { MAX_QUOTED_TEXT_CHARS } from '../../../../core/src/shared/text-limits.ts';
import { SETTABLE_TYPES } from '../graph-properties.ts';
import { mentionsTag, tagsIn } from '../graph-write-text.ts';
import { argString, ToolInputError } from '../tool-contracts/index.ts';
import type { WriteCall } from './approval-flow.ts';
import { hasTag, parseTagName, requireTagPermission, tagExists } from './graph-tags.ts';
import { MAX_TAG_EDITS, PUBLISHING_PROPERTY } from './graph-write-tools-constants.ts';
import {
  hiddenValueWarnings,
  PropertyChangeReader,
  readPropertyRequest,
  type PropertyChangeRules,
  type PropertyChanges,
  type PropertyRequest,
} from './property-changes.ts';
import type { WriteToolDeps } from './types.ts';
import type { NoteEntry } from './visible-notes.ts';
import { addMissingWarnings, refuseLooseningTags, textWarnings } from './written-content.ts';

const STATUS_IDENT = 'logseq.property/status';
const STATUS_WORD_SEPARATOR = /[ _]+/g;

type BlockEditRequest = {
  uuid: string;
  content: string | null;
  addTags: string[];
  removeTags: string[];
  properties: PropertyRequest;
};

export type BlockEdit = PropertyChanges & {
  node: GNode;
  page: string;
  content: string | null;
  addTags: string[];
  removeTags: string[];
  /** Goes through `upsert task`, which also makes the block a task. */
  status: { title: string; token: string } | null;
};

function unsupportedPropertyReason(property: PropertyInfo): string {
  if (!SETTABLE_TYPES.has(property.type ?? '')) return `its type (${property.type ?? 'unknown'}) can't be set here`;
  if (PUBLISHING_PROPERTY.test(property.ident)) return 'it is a publishing setting, which can put pages on the web';

  return "it is one of Logseq's own settings that the AI may not change";
}

const BLOCK_PROPERTY_RULES: PropertyChangeRules = {
  target: 'block',
  messages: {
    missing: (name) =>
      `There is no property "${name}". Only existing properties can be used (list_properties shows them); the user can create new ones.`,
    protected: (property) => `"${property.title}" is one of the user's privacy settings; only the user may change it.`,
    unsupported: (property) =>
      `"${property.title}" can't be changed by the AI: ${unsupportedPropertyReason(property)}.`,
  },
  removalRefusal: (property) =>
    property.ident === STATUS_IDENT ? 'A task keeps a status; set a different one instead (e.g. "Canceled").' : null,
};

type TagListRequest = { policy: WriteToolDeps['policy']; fieldName: 'add_tags' | 'remove_tags' };

function readTagNames(value: unknown, { policy, fieldName }: TagListRequest): string[] {
  if (value === undefined || value === null) return [];

  if (!Array.isArray(value) || value.length > MAX_TAG_EDITS) {
    throw new ToolInputError(`"${fieldName}" must be a list of tag names`);
  }

  return value.map((tagValue) => {
    const name = parseTagName(String(tagValue));

    if (name === null) {
      throw new ToolInputError(
        `invalid tag name in "${fieldName}": ${String(tagValue).slice(0, MAX_QUOTED_TEXT_CHARS)}`,
      );
    }

    requireTagPermission(policy, name, fieldName === 'add_tags' ? 'add' : 'remove');
    return name;
  });
}

function readContent(editArguments: Record<string, unknown>): string | null {
  const content = argString(editArguments, 'content', { required: false, max: 20_000 });
  if (content === undefined) return null;

  const text = content.replace(CARRIAGE_RETURN_LINE_BREAK, '\n').trim();
  if (text === '') throw new ToolInputError('an edit has empty "content" (use remove_blocks to delete a block)');

  return text;
}

function changesNothing({ content, addTags, removeTags, sets, removals, status, access }: BlockEdit): boolean {
  const changes = [addTags, removeTags, sets, removals];
  return content === null && status === null && access === null && changes.every((list) => list.length === 0);
}

/** Status is set by its own command, so it leaves the ordinary property changes. */
function separateStatus(changes: PropertyChanges): PropertyChanges & Pick<BlockEdit, 'status'> {
  const title = changes.sets.find((set) => set.info.ident === STATUS_IDENT)?.shown;

  return {
    ...changes,
    sets: changes.sets.filter((set) => set.info.ident !== STATUS_IDENT),
    clearFirst: changes.clearFirst.filter((ident) => ident !== STATUS_IDENT),
    status: title === undefined ? null : { title, token: title.toLowerCase().replace(STATUS_WORD_SEPARATOR, '-') },
  };
}

/** Checks each edit of one update_blocks call and collects what its card should warn about. */
export class BlockEditPlanner {
  readonly warnings: string[] = [];
  readonly #call: WriteCall;
  readonly #propertyChanges: PropertyChangeReader;
  readonly #seenUuids = new Set<string>();
  readonly #tagExistsByName = new Map<string, boolean>();
  #droppedHiddenLinkCount = 0;

  constructor(call: WriteCall, properties: ReadonlyMap<string, PropertyInfo>) {
    this.#call = call;
    this.#propertyChanges = new PropertyChangeReader(call.notes, properties, BLOCK_PROPERTY_RULES);
  }

  async planAll(rawEdits: readonly unknown[]): Promise<BlockEdit[]> {
    const edits: BlockEdit[] = [];
    for (const rawEdit of rawEdits) edits.push(await this.#plan(this.#readRequest(rawEdit)));

    if (this.#droppedHiddenLinkCount > 0) {
      this.warnings.push(
        `These blocks link to ${this.#droppedHiddenLinkCount} thing(s) the AI can't see; the new text removes ${this.#droppedHiddenLinkCount === 1 ? 'that link' : 'those links'}.`,
      );
    }

    return edits;
  }

  #readRequest(rawEdit: unknown): BlockEditRequest {
    if (rawEdit === null || typeof rawEdit !== 'object' || Array.isArray(rawEdit)) {
      throw new ToolInputError('each edit must be an object with "uuid"');
    }

    const editArguments = rawEdit as Record<string, unknown>;
    const uuid = argString(editArguments, 'uuid', { required: true, max: 64 }).toLowerCase();
    if (this.#seenUuids.has(uuid)) throw new ToolInputError(`block ${uuid} is edited twice`);

    this.#seenUuids.add(uuid);
    const { policy } = this.#call.notes;
    return {
      uuid,
      content: readContent(editArguments),
      addTags: readTagNames(editArguments.add_tags, { policy, fieldName: 'add_tags' }),
      removeTags: readTagNames(editArguments.remove_tags, { policy, fieldName: 'remove_tags' }),
      properties: readPropertyRequest(editArguments),
    };
  }

  async #plan({ uuid, properties, ...request }: BlockEditRequest): Promise<BlockEdit> {
    const { notes } = this.#call;
    const entry = await notes.block(uuid);
    const { node, chain } = entry;
    const changes = separateStatus(await this.#propertyChanges.read(node, properties, this.warnings));
    this.warnings.push(...(await hiddenValueWarnings(notes, node, changes)));
    const edit: BlockEdit = { ...request, ...changes, node, page: chain.at(-1)?.title ?? '?' };

    if (changesNothing(edit)) {
      throw new ToolInputError(
        `edit for ${uuid} changes nothing (give content, tags or properties; the block may not have the properties to remove)`,
      );
    }

    for (const tagName of edit.addTags) await this.#requireExistingTag(tagName);
    if (edit.content === null) return edit;

    await this.#checkNewText(entry, edit.content);
    return this.#call.aiTag && this.#needsAiTag(entry, edit.addTags, this.#call.aiTag)
      ? { ...edit, addTags: [...edit.addTags, this.#call.aiTag.title] }
      : edit;
  }

  async #requireExistingTag(tagName: string): Promise<void> {
    const key = tagName.toLowerCase();
    const isExisting = this.#tagExistsByName.get(key) ?? (await tagExists(this.#call.writer, tagName));
    this.#tagExistsByName.set(key, isExisting);

    if (!isExisting) {
      throw new ToolInputError(
        `the tag "${tagName}" doesn't exist; only existing tags can be added (create_tag makes a new one first)`,
      );
    }
  }

  async #checkNewText({ node }: NoteEntry, content: string): Promise<void> {
    const { notes } = this.#call;

    // Dropping #private (or another tag your rules use) from the text would remove the tag.
    for (const tag of node.tags) {
      if (
        notes.policy.isProtectedTag(tag.title) &&
        mentionsTag(node.title, tag.title) &&
        !mentionsTag(content, tag.title)
      ) {
        throw new ToolInputError(
          `The new text drops #${tag.title}, one of the user's privacy tags; only the user may remove it. Keep it in the text.`,
        );
      }
    }

    refuseLooseningTags(notes.policy, content, [...node.tags.map((tag) => tag.title), ...tagsIn(node.title)]);
    addMissingWarnings(this.warnings, await textWarnings(notes, content));
    this.#droppedHiddenLinkCount += await this.#countDroppedHiddenLinks(node, content);
  }

  /** Links the AI couldn't see (shown to it as [hidden]) that the new text would drop. */
  async #countDroppedHiddenLinks(node: GNode, content: string): Promise<number> {
    const { notes } = this.#call;
    const linkedNodes = await notes.reader.byIds(node.refs.map((reference) => reference.id));
    const hiddenNodes = linkedNodes.filter((linkedNode) => !notes.canSee(linkedNode, chainOf(linkedNode)));
    return hiddenNodes.filter(({ title, uuid }) => !content.includes(title) && !(uuid && content.includes(uuid)))
      .length;
  }

  /** A text edit marks the block as AI-written, unless it already sits under an AI-tagged block. */
  #needsAiTag({ node, chain }: NoteEntry, addTags: readonly string[], aiTag: NonNullable<WriteCall['aiTag']>): boolean {
    return (
      !aiTag.covers([node, ...chain]) &&
      !hasTag(
        addTags.map((title) => ({ title })),
        aiTag.title,
      )
    );
  }
}
