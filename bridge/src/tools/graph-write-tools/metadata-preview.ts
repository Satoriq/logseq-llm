import type { GNode } from '../../graph/graph-entities/index.ts';
import { ACCESS_PROPERTY } from '../../policy/privacy-policy/index.ts';
import { cardValue } from '../graph-write-properties.ts';
import { formatTag } from '../graph-write-text.ts';
import type { PropertyChanges } from './property-changes.ts';

type Tag = { title: string; ident: string | null };

/** The user's tags as card text, with a leading space. Logseq's own class tags are left out. */
export function tagSuffix(tags: readonly Tag[]): string {
  const userTags = tags.filter((tag) => !tag.ident?.startsWith('logseq.class/'));
  return userTags.length > 0 ? ` ${userTags.map((tag) => formatTag(tag.title)).join(' ')}` : '';
}

/** A node's tags after the change. */
export function tagsAfter<AddedTag extends Tag>(
  node: GNode,
  added: readonly AddedTag[],
  removedNames: readonly string[],
): (GNode['tags'][number] | AddedTag)[] {
  const removed = new Set(removedNames.map((name) => name.toLowerCase()));
  const current = new Set(node.tags.map((tag) => tag.title.toLowerCase()));
  return [
    ...node.tags.filter((tag) => !removed.has(tag.title.toLowerCase())),
    ...added.filter((tag) => !current.has(tag.title.toLowerCase())),
  ];
}

/** Only the properties this change touches, as "name:: value" lines under the text. */
export function propertyLines(
  node: GNode,
  { sets, removals, access }: Pick<PropertyChanges, 'sets' | 'removals' | 'access'>,
): { before: string[]; after: string[] } {
  const touched = new Set([...sets.map((set) => set.info.ident), ...removals.map((property) => property.ident)]);

  return {
    before: node.properties
      .filter((property) => touched.has(property.info.ident))
      .map((property) => `${property.info.title}:: ${cardValue(property)}`),
    after: [
      ...sets.map((set) => `${set.info.title}:: ${set.shown}`),
      ...(access === null ? [] : [`${ACCESS_PROPERTY}:: ${access}`]),
    ],
  };
}
