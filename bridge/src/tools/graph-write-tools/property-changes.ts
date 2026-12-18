import type { GNode, PropEntry, PropertyInfo } from '../../graph/graph-entities/index.ts';
import { ACCESS_PROPERTY } from '../../policy/privacy-policy/index.ts';
import { TRAILING_PROPERTY_MARKER } from '../../../../core/src/shared/text-patterns.ts';
import { requireWritableProperty, type PropertyWriteMessages } from '../../../../core/src/tools/write-rules/index.ts';
import { ednKeyword } from '../graph-write-properties.ts';
import { tagsEdn } from '../graph-write-text.ts';
import { ToolInputError } from '../tool-contracts/index.ts';
import { ensureAccessEntryEdn } from './graph-tags.ts';
import type { GraphWriter } from './graph-writer.ts';
import { MAX_PROPERTY_EDITS, MAX_PROPERTY_NAME_CHARS, MAX_PROPERTY_VALUES } from './graph-write-tools-constants.ts';
import { convertPropertyValue, type PropertyValue } from './property-values.ts';
import type { VisibleNotes } from './visible-notes.ts';

/** A new restrictive mark is safe; an existing mark remains user-only. */
export type AccessMark = 'local-only' | 'none';

export type PropertySet = PropertyValue & { info: PropertyInfo };

/** The raw change lists of one block or page, checked for shape and size only. */
export type PropertyRequest = { set: [string, unknown][]; remove: unknown[] };

export type PropertyChanges = {
  sets: PropertySet[];
  access: AccessMark | null;
  removals: PropertyInfo[];
  /** Properties to clear before setting, so a set replaces instead of adding a second value. */
  clearFirst: string[];
};

export type PropertyChangeRules = {
  /** What is being changed, as error messages name it. */
  target: 'block' | 'page';
  messages: PropertyWriteMessages;
  /** Why this property may not be removed, or null if it may. */
  removalRefusal?: (property: PropertyInfo) => string | null;
};

export function readPropertyRequest(changeArguments: Record<string, unknown>): PropertyRequest {
  const rawSet = changeArguments.set_properties ?? {};

  if (typeof rawSet !== 'object' || Array.isArray(rawSet)) {
    throw new ToolInputError('"set_properties" must be an object like {"priority": "High"}');
  }

  const set = Object.entries(rawSet);
  if (set.length > MAX_PROPERTY_EDITS) throw new ToolInputError('at most 20 properties can be set at once');

  const remove = changeArguments.remove_properties ?? [];

  if (!Array.isArray(remove) || remove.length > MAX_PROPERTY_EDITS) {
    throw new ToolInputError('"remove_properties" must be a list of property names');
  }

  return { set, remove };
}

function isAccessProperty(name: string): boolean {
  return name.trim().replace(TRAILING_PROPERTY_MARKER, '').toLowerCase() === ACCESS_PROPERTY;
}

function hasProperty(node: GNode, ident: string): boolean {
  return node.properties.some((property) => property.info.ident === ident);
}

/** Turns requested property changes into ones Logseq can apply, refusing what only the user may do. */
export class PropertyChangeReader {
  readonly #notes: VisibleNotes;
  readonly #properties: ReadonlyMap<string, PropertyInfo>;
  readonly #rules: PropertyChangeRules;

  constructor(notes: VisibleNotes, properties: ReadonlyMap<string, PropertyInfo>, rules: PropertyChangeRules) {
    this.#notes = notes;
    this.#properties = properties;
    this.#rules = rules;
  }

  /** `warnings` collects what the card should say about the new values. */
  async read(node: GNode, request: PropertyRequest, warnings: string[]): Promise<PropertyChanges> {
    const accessEntries = request.set.filter(([name]) => isAccessProperty(name));
    const access = this.#readAccess(node, accessEntries);
    const sets: PropertySet[] = [];

    for (const [name, value] of request.set) {
      if (isAccessProperty(name)) continue;

      const info = this.#requireProperty(name);

      if (sets.some((set) => set.info.ident === info.ident)) {
        throw new ToolInputError(`"${info.title}" is set twice in one edit`);
      }

      sets.push({ info, ...(await this.#convertValues(info, value, warnings)) });
    }

    const clearFirst = sets.filter(({ info }) => hasProperty(node, info.ident)).map(({ info }) => info.ident);
    return { sets, access, removals: this.#readRemovals(node, request.remove, sets), clearFirst };
  }

  #readAccess(node: GNode, entries: [string, unknown][]): AccessMark | null {
    const [entry] = entries;
    if (!entry) return null;

    if (entries.length > 1 || node.props.has(ACCESS_PROPERTY)) {
      throw new ToolInputError(
        `ai-access can only be added once to a ${this.#rules.target} that does not already have it. The user must change or remove an existing mark.`,
      );
    }

    const [, value] = entry;

    if (value !== 'local-only' && value !== 'none') {
      throw new ToolInputError(
        'ai-access is one of the user\'s privacy settings. It can only be added as "local-only" or "none".',
      );
    }

    return value;
  }

  #requireProperty(name: string): PropertyInfo {
    const isUnusableName = name.trim() === '' || name.length > MAX_PROPERTY_NAME_CHARS;

    // A page update reports such a name as an unknown property instead.
    if (this.#rules.target === 'block' && isUnusableName) {
      throw new ToolInputError('property names must be non-empty strings');
    }

    return requireWritableProperty({
      properties: this.#properties,
      name,
      isProtectedProperty: (title) => this.#notes.policy.isProtectedProperty(title),
      messages: this.#rules.messages,
    });
  }

  async #convertValues(property: PropertyInfo, value: unknown, warnings: string[]): Promise<PropertyValue> {
    const values: unknown[] = Array.isArray(value) ? value : [value];

    if (values.length === 0) {
      throw new ToolInputError(`"${property.title}": to clear it, use remove_properties`);
    }

    if (!property.many && values.length > 1) throw new ToolInputError(`"${property.title}" takes one value`);
    if (values.length > MAX_PROPERTY_VALUES) throw new ToolInputError(`"${property.title}": at most 50 values`);

    const convertedByEdn = new Map<string, PropertyValue>();

    for (const item of values) {
      const converted = await convertPropertyValue({ property, value: item, notes: this.#notes, warnings });
      if (!convertedByEdn.has(converted.edn)) convertedByEdn.set(converted.edn, converted);
    }

    const ednValues = [...convertedByEdn.keys()].join(' ');
    return {
      edn: property.many ? `[${ednValues}]` : ednValues,
      shown: [...convertedByEdn.values()].map((converted) => converted.shown).join(', '),
    };
  }

  #readRemovals(node: GNode, names: readonly unknown[], sets: readonly PropertySet[]): PropertyInfo[] {
    const removalsByIdent = new Map<string, PropertyInfo>();

    for (const rawName of names) {
      const property = this.#requireRemovable(String(rawName));

      if (sets.some((set) => set.info.ident === property.ident)) {
        throw new ToolInputError(`"${property.title}" is both set and removed`);
      }

      if (hasProperty(node, property.ident)) removalsByIdent.set(property.ident, property);
    }

    return [...removalsByIdent.values()];
  }

  #requireRemovable(name: string): PropertyInfo {
    if (isAccessProperty(name)) {
      throw new ToolInputError(
        "ai-access is one of the user's privacy settings. It can only be added as a restrictive mark; only the user can remove it.",
      );
    }

    const property = this.#requireProperty(name);
    const refusal = this.#rules.removalRefusal?.(property) ?? null;
    if (refusal !== null) throw new ToolInputError(refusal);

    return property;
  }
}

/** How many values of this entry link to things the AI can't see (they'd be replaced unseen). */
async function countHiddenValues(notes: VisibleNotes, entry: PropEntry): Promise<number> {
  const valueLinks = entry.values.map((value) => [
    ...(value.target ? [value.target.id] : []),
    ...value.refs.map((reference) => reference.id),
  ]);
  const hiddenIds = await notes.hiddenNodeIds([...new Set(valueLinks.flat())]);
  return valueLinks.filter((ids) => ids.some((id) => hiddenIds.has(id))).length;
}

export async function hiddenValueWarnings(
  notes: VisibleNotes,
  node: GNode,
  { clearFirst, removals }: Pick<PropertyChanges, 'clearFirst' | 'removals'>,
): Promise<string[]> {
  const warnings: string[] = [];

  for (const ident of [...clearFirst, ...removals.map((property) => property.ident)]) {
    const entry = node.properties.find((property) => property.info.ident === ident);
    const hiddenCount = entry ? await countHiddenValues(notes, entry) : 0;

    if (entry && hiddenCount > 0) {
      warnings.push(`Replaces ${hiddenCount} value(s) of "${entry.info.title}" that the AI can't see.`);
    }
  }

  return warnings;
}

/** The `upsert block` / `upsert page` options for one set of tag and property changes. */
export async function metadataOptions(
  writer: GraphWriter,
  changes: PropertyChanges & { addTags: readonly string[]; removeTags: readonly string[] },
): Promise<Record<string, string>> {
  const { addTags, removeTags, sets, access, removals, clearFirst } = changes;
  // The CLI removes before it sets, so clearing first makes a set replace the old value.
  const cleared = [...new Set([...clearFirst, ...removals.map((property) => property.ident)])];
  const entries = [
    ...sets.map((set) => `${ednKeyword(set.info.ident)} ${set.edn}`),
    ...(access === null ? [] : [await ensureAccessEntryEdn(writer, access)]),
  ];

  return {
    ...(addTags.length > 0 ? { 'update-tags': tagsEdn(addTags) } : {}),
    ...(removeTags.length > 0 ? { 'remove-tags': tagsEdn(removeTags) } : {}),
    ...(cleared.length > 0 ? { 'remove-properties': `[${cleared.map(ednKeyword).join(' ')}]` } : {}),
    ...(entries.length > 0 ? { 'update-properties': `{${entries.join(' ')}}` } : {}),
  };
}
