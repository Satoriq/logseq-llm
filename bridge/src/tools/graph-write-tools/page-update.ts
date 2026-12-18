import type { GNode, PropertyInfo } from '../../graph/graph-entities/index.ts';
import { ACCESS_PROPERTY } from '../../policy/privacy-policy/index.ts';
import { argString, ToolInputError } from '../tool-contracts/index.ts';
import type { WriteCall } from './approval-flow.ts';
import { addableTag, hasTag, requireTagName, requireTagPermission } from './graph-tags.ts';
import type { GraphWriter } from './graph-writer.ts';
import { MAX_TAG_EDITS, PUBLISHING_PROPERTY } from './graph-write-tools-constants.ts';
import { propertyLines, tagsAfter, tagSuffix } from './metadata-preview.ts';
import {
  hiddenValueWarnings,
  metadataOptions,
  PropertyChangeReader,
  readPropertyRequest,
  type PropertyChangeRules,
  type PropertyChanges,
} from './property-changes.ts';
import type { VisibleNotes } from './visible-notes.ts';

type AddedTag = { id: number; title: string; ident: string | null };

/** One page's checked changes, with its tags and properties as they will be. */
export type PageUpdate = {
  page: GNode;
  changes: PropertyChanges & { addTags: string[]; removeTags: string[] };
  updated: Pick<GNode, 'tags' | 'props'>;
  warnings: string[];
};

const PAGE_PROPERTY_RULES: PropertyChangeRules = {
  target: 'page',
  messages: {
    missing: (name) => `There is no property "${name}". Use create_property first if it should be new.`,
    protected: (property) =>
      `"${property.title}" is one of the user's privacy settings; only a new restrictive ai-access mark is allowed here.`,
    unsupported: (property) =>
      `"${property.title}" can't be changed by the AI: ${PUBLISHING_PROPERTY.test(property.ident) ? 'it is a publishing setting, which can put pages on the web' : 'Logseq keeps it read-only or its value type is unsupported'}.`,
  },
};

function readTagNames(notes: VisibleNotes, value: unknown, field: 'add_tags' | 'remove_tags'): string[] {
  if (value === undefined || value === null) return [];

  if (!Array.isArray(value) || value.length > MAX_TAG_EDITS) {
    throw new ToolInputError(`"${field}" must be a list of at most 20 tag names`);
  }

  const namesByKey = new Map<string, string>();

  for (const rawName of value) {
    const name = requireTagName(rawName, field);
    if (namesByKey.has(name.toLowerCase())) continue;

    requireTagPermission(notes.policy, name, field === 'add_tags' ? 'add' : 'remove');
    namesByKey.set(name.toLowerCase(), name);
  }

  return [...namesByKey.values()];
}

async function readAddedTags(notes: VisibleNotes, value: unknown): Promise<AddedTag[]> {
  const tags: AddedTag[] = [];

  for (const title of readTagNames(notes, value, 'add_tags')) {
    const { id, ident } = await addableTag(notes, title);
    tags.push({ id, title, ident });
  }

  return tags;
}

function readRemovedTags(
  notes: VisibleNotes,
  value: unknown,
  {
    page,
    addTags,
  }: {
    page: GNode;
    addTags: readonly AddedTag[];
  },
): string[] {
  const names = readTagNames(notes, value, 'remove_tags');

  if (names.some((name) => hasTag(addTags, name))) {
    throw new ToolInputError('a tag cannot be both added and removed');
  }

  for (const name of names) {
    if (!hasTag(page.tags, name)) throw new ToolInputError(`The page does not have #${name}.`);
  }

  return names;
}

function propsAfter(page: GNode, { sets, removals, access }: PropertyChanges): GNode['props'] {
  const props = new Map(page.props);
  for (const removal of removals) props.delete(removal.title.toLowerCase());
  for (const set of sets) props.set(set.info.title.toLowerCase(), [set.shown]);
  if (access !== null) props.set(ACCESS_PROPERTY, [access]);

  return props;
}

function isEmptyChange({ addTags, removeTags, sets, removals, access }: PageUpdate['changes']): boolean {
  return access === null && [addTags, removeTags, sets, removals].every((list) => list.length === 0);
}

function keepsPagePrivacy(notes: VisibleNotes, page: GNode, updated: PageUpdate['updated']): boolean {
  return notes.keepsPrivacy({ node: page, chain: [] }, { node: { ...page, ...updated }, chain: [] });
}

/** Checks one page's changes against the privacy rules. Nothing is written here. */
export async function planPageUpdate(
  { notes }: WriteCall,
  properties: ReadonlyMap<string, PropertyInfo>,
  updateArguments: Record<string, unknown>,
): Promise<PageUpdate> {
  const title = argString(updateArguments, 'page', { required: true, max: 300 }).trim();
  const page = await notes.page(title);
  const addTags = await readAddedTags(notes, updateArguments.add_tags);
  const removeTags = readRemovedTags(notes, updateArguments.remove_tags, { page, addTags });

  const warnings: string[] = [];
  const propertyChanges = await new PropertyChangeReader(notes, properties, PAGE_PROPERTY_RULES).read(
    page,
    readPropertyRequest(updateArguments),
    warnings,
  );
  const changes = { ...propertyChanges, addTags: addTags.map((tag) => tag.title), removeTags };
  if (isEmptyChange(changes)) throw new ToolInputError('this page update changes nothing');

  warnings.push(...(await hiddenValueWarnings(notes, page, changes)));
  const updated = { tags: tagsAfter(page, addTags, removeTags), props: propsAfter(page, changes) };

  if (!keepsPagePrivacy(notes, page, updated)) {
    throw new ToolInputError(
      'This metadata change would make the page more visible under the privacy rules, so it is not allowed.',
    );
  }

  return { page, changes, updated, warnings };
}

export function pageUpdateDiff({ page, changes, updated }: PageUpdate): { before: string; after: string } {
  const { before, after } = propertyLines(page, changes);
  return {
    before: [`Page "${page.title}"${tagSuffix(page.tags)}`, ...before].join('\n'),
    after: [`Page "${page.title}"${tagSuffix(updated.tags)}`, ...after].join('\n'),
  };
}

/** Everything the privacy rules read from a page, as one comparable string. */
function privacyFingerprint({ tags, props }: GNode): string {
  return JSON.stringify({
    tags: tags.map((tag) => [tag.id, tag.title]).sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
    props: [...props.entries()]
      .map(([name, values]) => [name, [...values].sort()])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
  });
}

/** Re-checks the page, then writes it. */
export async function applyPageUpdate(
  writer: GraphWriter,
  notes: VisibleNotes,
  { page, changes, updated }: PageUpdate,
): Promise<void> {
  const current = await notes.page(page.title);

  if (current.id !== page.id || privacyFingerprint(current) !== privacyFingerprint(page)) {
    throw new Error('The page changed while this card was waiting. Read it again first.');
  }

  if (!keepsPagePrivacy(notes, current, updated)) {
    throw new Error(
      'The privacy rules changed while this card was waiting, so this update would now make the page more visible. Nothing was changed.',
    );
  }

  await writer.apply(['upsert', 'page'], { id: String(page.id), ...(await metadataOptions(writer, changes)) });
}
