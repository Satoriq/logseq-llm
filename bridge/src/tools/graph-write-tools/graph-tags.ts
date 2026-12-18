import { resultItems } from '../../graph/graph-entities/index.ts';
import type { GNode, PropertyInfo } from '../../graph/graph-entities/index.ts';
import { ednString } from '../../graph/edn-serialization.ts';
import { GraphError } from '../../graph/graph-reader/index.ts';
import { ACCESS_PROPERTY } from '../../policy/privacy-policy/index.ts';
import { displayText } from '../../../../core/src/shared/text-format.ts';
import { LEADING_HASH, PAGE_LINK_WRAPPER } from '../../../../core/src/shared/text-patterns.ts';
import { cliMessage } from '../cli-result-utils.ts';
import { ednKeyword } from '../graph-write-properties.ts';
import { ToolInputError } from '../tool-contracts/index.ts';
import type { GraphWriter } from './graph-writer.ts';
import { MAX_TAG_CANDIDATES } from './graph-write-tools-constants.ts';
import type { WriteToolDeps } from './types.ts';
import type { VisibleNotes } from './visible-notes.ts';

const TAG_NAME_RE = /^[^\n"\\[\]]{1,80}$/;

export function hasTag(tags: readonly { title: string }[], name: string): boolean {
  return tags.some((tag) => tag.title.toLowerCase() === name.toLowerCase());
}

export async function tagExists({ dependencies, graph }: GraphWriter, name: string): Promise<boolean> {
  const cliResult = await dependencies.run({ command: ['search', 'tag'], graph, options: { content: name } });
  if (!cliResult.ok) throw new GraphError('cli', cliMessage(cliResult));

  return resultItems(cliResult.json).some(
    (item) => displayText(item['block/title'] ?? item.title).toLowerCase() === name.toLowerCase(),
  );
}

/** A tag has to exist before it's used. */
export async function createMissingTag(writer: GraphWriter, name: string): Promise<void> {
  if (await tagExists(writer, name)) return;

  await writer.apply(['upsert', 'tag'], { name }, `couldn't create the tag "${name}": `);
}

/** The user's own ai-access property, if this graph has one. */
export async function findAccessProperty(reader: WriteToolDeps['reader']): Promise<PropertyInfo | undefined> {
  return [...(await reader.properties()).values()].find(
    (property) => !property.builtIn && property.title.toLowerCase() === ACCESS_PROPERTY,
  );
}

/** One `property value` pair that sets ai-access. */
export function accessEntryEdn(accessProperty: PropertyInfo, value: string): string {
  return `${ednKeyword(accessProperty.ident)} ${ednString(value)}`;
}

/** Sets ai-access, creating the property if this graph doesn't have it yet. */
export async function ensureAccessEntryEdn(writer: GraphWriter, value: string): Promise<string> {
  const { reader } = writer.dependencies;
  let accessProperty = await findAccessProperty(reader);

  if (!accessProperty) {
    await writer.apply(
      ['upsert', 'property'],
      { name: ACCESS_PROPERTY, type: 'default', cardinality: 'one' },
      `couldn't create the "${ACCESS_PROPERTY}" property: `,
    );
    reader.dropPropertyCache();
    accessProperty = await findAccessProperty(reader);
    if (!accessProperty) throw new Error(`the "${ACCESS_PROPERTY}" property wasn't created`);
  }

  return accessEntryEdn(accessProperty, value);
}

function withoutTagSyntax(text: string): string {
  return text.trim().replace(LEADING_HASH, '').replace(PAGE_LINK_WRAPPER, '$1');
}

/** The tag name in `#name`, `#[[name]]` or plain text; null if it can't be one. */
export function parseTagName(text: string): string | null {
  const name = withoutTagSyntax(text);
  return TAG_NAME_RE.test(name) ? name : null;
}

export function requireTagName(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new ToolInputError(`"${field}" must be a tag name`);

  const name = withoutTagSyntax(value).trim();
  if (!TAG_NAME_RE.test(name)) throw new ToolInputError(`"${field}" is not a valid tag name`);

  return name;
}

/** Privacy tags can be added at most, and ones that loosen privacy not even that. */
export function requireTagPermission(policy: WriteToolDeps['policy'], name: string, action: 'add' | 'remove'): void {
  const permission = policy.tagWrite(name);

  if (permission === 'blocked') {
    throw new ToolInputError(`#${name} is one of the user's privacy tags. It can only be changed by the user.`);
  }

  if (permission === 'add-only' && action === 'remove') {
    throw new ToolInputError(`#${name} is one of the user's privacy tags. It can only be added.`);
  }
}

async function findTag(reader: WriteToolDeps['reader'], name: string): Promise<GNode | undefined> {
  const tagIds = await reader.searchTags(name);
  return (await reader.byIds(tagIds.slice(0, MAX_TAG_CANDIDATES))).find(
    (node) => node.title.toLowerCase() === name.toLowerCase() && node.ident?.includes('.class/'),
  );
}

/** Tag lookup is privacy filtered too: a hidden tag stays indistinguishable from a missing tag. */
export async function visibleTag(notes: VisibleNotes, name: string): Promise<GNode> {
  const tagNode = await findTag(notes.reader, name);
  if (!tagNode || !notes.canSee(tagNode)) throw new ToolInputError(`No tag named "${name}".`);

  return tagNode;
}

/**
 * A tag to put on a note. Adding one of the user's privacy tags (#private, say) only tightens
 * privacy, and the tag is hidden from models that may not read its notes, so it resolves here.
 */
export async function addableTag(notes: VisibleNotes, name: string): Promise<GNode> {
  if (notes.policy.tagWrite(name) !== 'add-only') return visibleTag(notes, name);

  const tagNode = await findTag(notes.reader, name);
  if (!tagNode) throw new ToolInputError(`No tag named "${name}".`);

  return tagNode;
}
