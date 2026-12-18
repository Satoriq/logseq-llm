import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import type { GNode, PropertyInfo } from '../../graph/graph-entities/index.ts';
import { resolveProperty } from '../graph-properties.ts';
import { tagsEdn } from '../graph-write-text.ts';
import { ToolInputError } from '../tool-contracts/index.ts';
import type { ToolDef } from '../tool-contracts/index.ts';
import type { ApprovalFlow, WriteCall } from './approval-flow.ts';
import { requireTagName, tagExists, visibleTag } from './graph-tags.ts';
import { MAX_SCHEMA_PROPERTIES, WRITE_CARD_TITLE } from './graph-write-tools-constants.ts';
import type { Applied, Prepared } from './types.ts';
import type { VisibleNotes } from './visible-notes.ts';

const CREATE_TOOL = 'create_tag';
const UPDATE_TOOL = 'update_tag';

export const PRIVACY_TAG_LOCKED =
  'A privacy tag can only be added to notes; only the user may rename it or change its schema.';

const PROPERTY_NAMES_SCHEMA = { type: 'array', items: { type: 'string' }, maxItems: 30 };

const CREATE_SCHEMA: ToolDef['inputSchema'] = objectInput(
  {
    name: { type: 'string', description: 'Tag name, without #' },
    schema_properties: PROPERTY_NAMES_SCHEMA,
  },
  ['name'],
);

const UPDATE_SCHEMA: ToolDef['inputSchema'] = objectInput(
  {
    tag: { type: 'string', description: 'Existing tag name' },
    new_name: { type: 'string', description: 'Optional new tag name' },
    add_schema_properties: PROPERTY_NAMES_SCHEMA,
    remove_schema_properties: PROPERTY_NAMES_SCHEMA,
  },
  ['tag'],
);

function requireSchemaProperty(
  { policy }: VisibleNotes,
  properties: ReadonlyMap<string, PropertyInfo>,
  name: string,
): PropertyInfo {
  const property = resolveProperty(properties, name);
  if (!property) throw new ToolInputError(`There is no property "${name}".`);

  if (policy.isProtectedProperty(property.title)) {
    throw new ToolInputError(
      `"${property.title}" is one of the user's privacy properties and cannot be put in an AI-managed tag schema.`,
    );
  }

  return property;
}

/** Titles of existing properties, without the user's privacy properties or duplicates. */
async function readSchemaProperties(notes: VisibleNotes, value: unknown, field: string): Promise<string[]> {
  if (value === undefined || value === null) return [];

  if (!Array.isArray(value) || value.length > MAX_SCHEMA_PROPERTIES) {
    throw new ToolInputError(`"${field}" must be a list of at most 30 property names`);
  }

  const properties = await notes.reader.properties();
  const titlesByKey = new Map<string, string>();

  for (const propertyName of value) {
    if (typeof propertyName !== 'string' || propertyName.trim() === '') {
      throw new ToolInputError(`every "${field}" entry must be a property name`);
    }

    const { title } = requireSchemaProperty(notes, properties, propertyName);
    if (!titlesByKey.has(title.toLowerCase())) titlesByKey.set(title.toLowerCase(), title);
  }

  return [...titlesByKey.values()];
}

async function prepareNewTag({ toolArguments, writer, notes }: WriteCall): Promise<Prepared> {
  const name = requireTagName(toolArguments.name, 'name');

  if (notes.policy.tagWrite(name) === 'blocked') {
    throw new ToolInputError(
      `#${name} can make notes more visible under the user's privacy rules, so only the user may create it.`,
    );
  }

  if (await tagExists(writer, name)) {
    throw new ToolInputError(`A tag named "${name}" can't be created (it may already exist).`);
  }

  const schema = await readSchemaProperties(notes, toolArguments.schema_properties, 'schema_properties');
  return {
    approval: {
      tool: CREATE_TOOL,
      title: WRITE_CARD_TITLE.createTag,
      target: 'new tag',
      body: {
        kind: 'diff',
        before: '(no tag)',
        after: `#${name}${schema.length ? `\nschema: ${schema.join(', ')}` : ''}`,
      },
      warnings: [],
      alwaysAsk: true,
    },
    targetUuids: [],
    apply: async () => {
      if (await tagExists(writer, name)) throw new Error(`A tag named "${name}" now exists. Read tags again first.`);

      const options = { name, ...(schema.length ? { 'add-properties': tagsEdn(schema) } : {}) };
      const uuids = await writer.resultUuids(await writer.apply(['upsert', 'tag'], options));
      return { summary: `created #${name}`, short: `created #${name}`, targetUuids: uuids, created: uuids };
    },
  };
}

type TagUpdate = { tag: GNode; nextName: string; add: string[]; remove: string[] };

function isSameName(first: string, second: string): boolean {
  return first.toLowerCase() === second.toLowerCase();
}

async function readNewName({ toolArguments, writer, notes }: WriteCall, tag: GNode): Promise<string> {
  const { new_name: newName } = toolArguments;
  const nextName = newName === undefined || newName === null ? tag.title : requireTagName(newName, 'new_name');

  if (notes.policy.tagWrite(tag.title) !== 'normal' || notes.policy.tagWrite(nextName) !== 'normal') {
    throw new ToolInputError(PRIVACY_TAG_LOCKED);
  }

  if (!isSameName(nextName, tag.title) && (await tagExists(writer, nextName))) {
    throw new ToolInputError(`A tag named "${nextName}" already exists.`);
  }

  return nextName;
}

async function readTagUpdate(call: WriteCall): Promise<TagUpdate> {
  const { toolArguments, notes } = call;
  const tag = await visibleTag(notes, requireTagName(toolArguments.tag, 'tag'));
  const nextName = await readNewName(call, tag);
  const add = await readSchemaProperties(notes, toolArguments.add_schema_properties, 'add_schema_properties');
  const remove = await readSchemaProperties(notes, toolArguments.remove_schema_properties, 'remove_schema_properties');

  if (add.some((property) => remove.some((removed) => isSameName(removed, property)))) {
    throw new ToolInputError('a schema property cannot be both added and removed');
  }

  if (nextName === tag.title && add.length === 0 && remove.length === 0) {
    throw new ToolInputError('this tag update changes nothing');
  }

  return { tag, nextName, add, remove };
}

async function applyTagUpdate(
  { writer, notes }: WriteCall,
  { tag, nextName, add, remove }: TagUpdate,
): Promise<Omit<Applied, 'targetUuids'>> {
  const current = await visibleTag(notes, tag.title);
  if (current.id !== tag.id) throw new Error('The tag changed while this card was waiting. Read tags again first.');

  if (!isSameName(nextName, tag.title) && (await tagExists(writer, nextName))) {
    throw new Error(`A tag named "${nextName}" now exists. Read tags again first.`);
  }

  await writer.apply(['upsert', 'tag'], {
    id: String(tag.id),
    ...(nextName === tag.title ? {} : { name: nextName }),
    ...(add.length ? { 'add-properties': tagsEdn(add) } : {}),
    ...(remove.length ? { 'remove-properties': tagsEdn(remove) } : {}),
  });
  return { summary: `updated #${tag.title}`, short: `updated #${tag.title}` };
}

async function prepareTagUpdate(call: WriteCall): Promise<Prepared> {
  const update = await readTagUpdate(call);
  const { tag, nextName, add, remove } = update;
  const targetUuids = tag.uuid ? [tag.uuid.toLowerCase()] : [];
  const after = [
    `#${nextName}`,
    ...remove.map((property) => `- schema: ${property}`),
    ...add.map((property) => `+ schema: ${property}`),
  ];
  return {
    approval: {
      tool: UPDATE_TOOL,
      title: WRITE_CARD_TITLE.updateTag,
      target: `#${tag.title}`,
      body: { kind: 'diff', before: `#${tag.title}`, after: after.join('\n') },
      warnings: [],
      alwaysAsk: true,
    },
    targetUuids,
    apply: async () => ({ ...(await applyTagUpdate(call, update)), targetUuids }),
  };
}

export function createTagTool(approvals: ApprovalFlow): ToolDef {
  return {
    name: CREATE_TOOL,
    kind: 'write',
    description:
      'Propose creating a tag, optionally with existing ordinary properties in its schema. Tags that could make notes more visible cannot be created by the AI.',
    inputSchema: CREATE_SCHEMA,
    label: () => 'proposing a new tag',
    run: approvals.runner(CREATE_TOOL, prepareNewTag),
  };
}

export function updateTagTool(approvals: ApprovalFlow): ToolDef {
  return {
    name: UPDATE_TOOL,
    kind: 'write',
    description:
      'Propose renaming a normal tag or changing its schema. Privacy tags and tags that could make notes more visible are user-only.',
    inputSchema: UPDATE_SCHEMA,
    label: () => 'proposing a tag schema change',
    run: approvals.runner(UPDATE_TOOL, prepareTagUpdate),
  };
}
