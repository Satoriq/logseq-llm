import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import type { GNode, PropertyInfo } from '../../graph/graph-entities/index.ts';
import { TRAILING_PROPERTY_MARKER } from '../../../../core/src/shared/text-patterns.ts';
import { resolveProperty } from '../graph-properties.ts';
import { argString, ToolInputError } from '../tool-contracts/index.ts';
import type { ToolDef } from '../tool-contracts/index.ts';
import type { ApprovalFlow, WriteCall } from './approval-flow.ts';
import { WRITE_CARD_TITLE } from './graph-write-tools-constants.ts';
import type { Prepared } from './types.ts';
import type { VisibleNotes } from './visible-notes.ts';

const CREATE_TOOL = 'create_property';
const UPDATE_TOOL = 'update_property_schema';

const PROPERTY_NAME_RE = /^[^\n\r"\\[\]]{1,80}$/;
const OWNED_PROPERTY_IDENT = /^(?:user\.property|plugin\.property\.[^/]+)\//u;

const PROPERTY_TYPES = ['default', 'number', 'date', 'checkbox', 'url'] as const;
type PropertyType = (typeof PROPERTY_TYPES)[number];
type Cardinality = 'one' | 'many';

const PROPERTY_FIELDS = {
  name: { type: 'string' },
  type: { type: 'string', enum: PROPERTY_TYPES },
  cardinality: { type: 'string', enum: ['one', 'many'] },
};

/** The requested type, or undefined when it isn't given. */
function readType(value: unknown): PropertyType | undefined {
  if (value === undefined || value === null) return undefined;

  const type = PROPERTY_TYPES.find((candidate) => candidate === value);
  if (type === undefined) throw new ToolInputError('"type" must be default, number, date, checkbox or url');

  return type;
}

/** The requested cardinality, or undefined when it isn't given. */
function readCardinality(value: unknown): Cardinality | undefined {
  if (value === undefined || value === null) return undefined;
  if (value !== 'one' && value !== 'many') throw new ToolInputError('"cardinality" must be one or many');

  return value;
}

function schemaText(name: string, type: string | null, cardinality: Cardinality): string {
  return `${name}\ntype: ${type ?? 'unknown'}\ncardinality: ${cardinality}`;
}

async function prepareNewProperty({ toolArguments, writer, notes }: WriteCall): Promise<Prepared> {
  const name = argString(toolArguments, 'name', { required: true, max: 80 })
    .trim()
    .replace(TRAILING_PROPERTY_MARKER, '');
  if (!PROPERTY_NAME_RE.test(name)) throw new ToolInputError('"name" must be 1 to 80 characters on one line');

  if (notes.policy.isProtectedProperty(name)) {
    throw new ToolInputError(`"${name}" is one of the user's privacy properties and only the user may create it.`);
  }

  const { reader } = notes;

  if (resolveProperty(await reader.properties(), name)) {
    throw new ToolInputError(`A property named "${name}" already exists.`);
  }

  const type = readType(toolArguments.type);
  if (type === undefined) throw new ToolInputError('"type" is required');

  const cardinality = readCardinality(toolArguments.cardinality);
  if (cardinality === undefined) throw new ToolInputError('"cardinality" is required');

  return {
    approval: {
      tool: CREATE_TOOL,
      title: WRITE_CARD_TITLE.createProperty,
      target: 'new property',
      body: { kind: 'diff', before: '(no property)', after: schemaText(name, type, cardinality) },
      warnings: [],
      alwaysAsk: true,
    },
    targetUuids: [],
    apply: async () => {
      if (resolveProperty(await reader.properties(), name)) {
        throw new Error(`A property named "${name}" now exists. Read properties again first.`);
      }

      const cliResult = await writer.apply(['upsert', 'property'], { name, type, cardinality });
      const created = await writer.resultUuids(cliResult);
      reader.dropPropertyCache();
      return { summary: `created property "${name}"`, short: `created "${name}"`, targetUuids: created, created };
    },
  };
}

type EditableProperty = { property: PropertyInfo; node: GNode };

async function findEditableProperty(notes: VisibleNotes, name: string): Promise<EditableProperty | null> {
  const property = resolveProperty(await notes.reader.properties(), name);
  if (!property || property.builtIn || !OWNED_PROPERTY_IDENT.test(property.ident)) return null;
  if (notes.policy.isProtectedProperty(property.title)) return null;

  const [node] = await notes.reader.byIds([property.id]);
  return node && notes.canSee(node) ? { property, node } : null;
}

type SchemaChange = { type?: PropertyType; cardinality?: Cardinality };

function readSchemaChange({ type: rawType, cardinality: rawCardinality }: Record<string, unknown>): SchemaChange {
  if (rawType === undefined && rawCardinality === undefined) {
    throw new ToolInputError('give "type", "cardinality", or both');
  }

  const type = readType(rawType);
  const cardinality = readCardinality(rawCardinality);
  return { ...(type ? { type } : {}), ...(cardinality ? { cardinality } : {}) };
}

async function requireUnchangedProperty({ reader }: VisibleNotes, property: PropertyInfo): Promise<void> {
  const current = resolveProperty(await reader.properties(), property.ident);

  if (current?.id !== property.id || current.type !== property.type || current.many !== property.many) {
    throw new Error('The property changed while this card was waiting. Read properties again first.');
  }
}

async function preparePropertyUpdate({ toolArguments, writer, notes }: WriteCall): Promise<Prepared> {
  const name = argString(toolArguments, 'name', { required: true, max: 200 });
  const editable = await findEditableProperty(notes, name);
  if (!editable) throw new ToolInputError(`No editable ordinary property named "${name}".`);

  const { property, node } = editable;
  const change = readSchemaChange(toolArguments);
  const cardinality: Cardinality = property.many ? 'many' : 'one';
  const nextType = change.type ?? property.type;
  const nextCardinality = change.cardinality ?? cardinality;

  if (nextType === property.type && nextCardinality === cardinality) {
    throw new ToolInputError('this property schema update changes nothing');
  }

  const targetUuids = node.uuid ? [node.uuid.toLowerCase()] : [];
  return {
    approval: {
      tool: UPDATE_TOOL,
      title: WRITE_CARD_TITLE.updateProperty,
      target: `property "${property.title}"`,
      body: {
        kind: 'diff',
        before: schemaText(property.title, property.type, cardinality),
        after: schemaText(property.title, nextType, nextCardinality),
      },
      warnings: ['Changing a property type or cardinality can change how Logseq interprets existing values.'],
      alwaysAsk: true,
    },
    targetUuids,
    apply: async () => {
      await requireUnchangedProperty(notes, property);
      await writer.apply(['upsert', 'property'], { id: String(property.id), ...change });
      notes.reader.dropPropertyCache();
      return { summary: `updated property "${property.title}"`, short: `updated "${property.title}"`, targetUuids };
    },
  };
}

export function createPropertyTool(approvals: ApprovalFlow): ToolDef {
  return {
    name: CREATE_TOOL,
    kind: 'write',
    description:
      'Propose creating a new ordinary property schema. Privacy properties and existing names are user-only.',
    inputSchema: objectInput(PROPERTY_FIELDS, ['name', 'type', 'cardinality']),
    label: () => 'proposing a new property',
    run: approvals.runner(CREATE_TOOL, prepareNewProperty),
  };
}

export function updatePropertySchemaTool(approvals: ApprovalFlow): ToolDef {
  return {
    name: UPDATE_TOOL,
    kind: 'write',
    description:
      'Propose changing the type or cardinality of one visible ordinary property. This never changes a privacy property or a Logseq built-in property.',
    inputSchema: objectInput(PROPERTY_FIELDS, ['name']),
    label: () => 'proposing a property schema change',
    run: approvals.runner(UPDATE_TOOL, preparePropertyUpdate),
  };
}
