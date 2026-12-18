/**
 * Normalized graph entities, built from the CLI's `query` JSON
 * (`{"status":"ok","data":{"result":[[{...}], ...]}}`, keys like "block/title", "db/id").
 */
import type { GNode, PropEntry, PropertyInfo, PropValue, Ref, TagRef } from './graph-entities-types.ts';
import { truncate } from '../shared/text-format.ts';
import { journalDayParts } from '../shared/journal-day.ts';

export type { GNode, PropEntry, PropertyInfo, PropValue, Ref, TagRef } from './graph-entities-types.ts';

const MAX_SERIALIZED_VALUE_CHARS = 300;

/** Types whose values are stored inline, not as references to other entities. */
export const INLINE_PROPERTY_TYPES: ReadonlySet<string> = new Set([
  'checkbox',
  'datetime',
  'string',
  'raw-number',
  'keyword',
  'map',
  'coll',
  'any',
  'json',
]);

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) ? value : null;
}

function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function entityId(value: unknown): number | null {
  const entity = asObject(value);
  return entity ? asInteger(entity['db/id']) : asInteger(value);
}

/** Flattens `data.result` rows (each a 1-tuple of a pulled map) into a list of maps. */
export function resultRows(json: unknown): Record<string, unknown>[] {
  const responseData = asObject(asObject(json)?.data);
  const result = responseData?.result;
  if (!Array.isArray(result)) return [];

  const rows: Record<string, unknown>[] = [];

  for (const row of result) {
    const cell: unknown = Array.isArray(row) ? row[0] : row;
    const entity = asObject(cell);
    if (entity) rows.push(entity);
  }

  return rows;
}

/** Items of a list/search command (`data.items`). */
export function resultItems(json: unknown): Record<string, unknown>[] {
  const items = asObject(asObject(json)?.data)?.items;
  return Array.isArray(items)
    ? items.map(asObject).filter((item): item is Record<string, unknown> => item !== null)
    : [];
}

function refOf(entity: Record<string, unknown>): Ref | null {
  const id = asInteger(entity['db/id']);
  if (id === null) return null;

  return {
    id,
    title: asString(entity['block/title']) ?? '',
    uuid: asString(entity['block/uuid']),
    isPage: asString(entity['block/name']) !== null || asString(entity['db/ident']) !== null,
  };
}

function refsOf(value: unknown): Ref[] {
  const references: Ref[] = [];

  for (const rawReference of Array.isArray(value) ? value : []) {
    const referenceEntity = asObject(rawReference);
    const reference = referenceEntity ? refOf(referenceEntity) : null;
    if (reference) references.push(reference);
  }

  return references;
}

function pad(number: number, width = 2): string {
  return String(number).padStart(width, '0');
}

/** 20261105 → "2026-11-05". */
export function formatJournalDay(day: number): string {
  const parts = journalDayParts(day);
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

/** Local time "2026-11-05 14:30", or just the date at midnight. */
export function formatDateTime(milliseconds: number): string {
  const dateTime = new Date(milliseconds);
  if (Number.isNaN(dateTime.getTime())) return String(milliseconds);

  const date = `${dateTime.getFullYear()}-${pad(dateTime.getMonth() + 1)}-${pad(dateTime.getDate())}`;
  return dateTime.getHours() === 0 && dateTime.getMinutes() === 0
    ? date
    : `${date} ${pad(dateTime.getHours())}:${pad(dateTime.getMinutes())}`;
}

function inlineText(value: unknown, propertyType: string | null): string | null {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return propertyType === 'datetime' ? formatDateTime(value) : String(value);
  if (typeof value === 'string') return value;

  if (value !== null && typeof value === 'object') {
    const serializedValue = JSON.stringify(value);
    return truncate(serializedValue, MAX_SERIALIZED_VALUE_CHARS);
  }

  return null;
}

/**
 * One pulled property value. A value entity Logseq made for this property (text, number, url,
 * or one of its fixed choices) is shown as its content; anything else is a link to a real
 * page/block/journal and keeps its target, so the privacy filter can check it.
 */
function propValue(value: unknown, propertyInfo: PropertyInfo): PropValue | null {
  const entity = asObject(value);

  if (!entity) {
    const text = inlineText(value, propertyInfo.type);
    return text === null ? null : { text, raw: text, target: null, refs: [] };
  }

  const id = asInteger(entity['db/id']);
  if (id === null) return null;

  if (isPropertyValueEntity(entity) || propertyInfo.choices.some((choice) => choice.id === id)) {
    const text = valueEntityText(entity, propertyInfo.type);
    return { text, raw: text, target: null, refs: refsOf(entity['block/refs']) };
  }

  const title = asString(entity['block/title']);
  const day = asInteger(entity['block/journal-day']);
  const text = day !== null ? formatJournalDay(day) : (title ?? '');
  return { text, raw: title ?? text, target: refOf(entity) as Ref, refs: [] };
}

function isPropertyValueEntity(entity: Record<string, unknown>): boolean {
  return (
    entity['logseq.property/created-from-property'] !== undefined || entity['block/closed-value-property'] !== undefined
  );
}

function valueEntityText(entity: Record<string, unknown>, propertyType: string | null): string {
  const title = asString(entity['block/title']);
  if (title !== null) return title;

  const rawValue = entity['logseq.property/value'];
  return (rawValue !== undefined ? inlineText(rawValue, propertyType) : null) ?? '';
}

/** Logseq DB keeps deleted pages and blocks in its recycle bin, marked with `deleted-at`. */
export const RECYCLED_AT_PROPERTY = 'logseq.property/deleted-at';

function isRecycled(entity: Record<string, unknown> | null): boolean {
  const value = entity?.[RECYCLED_AT_PROPERTY];
  return value !== undefined && value !== null && value !== false;
}

/** True when the entity, its page or any pulled ancestor is in the recycle bin. */
export function isRecycledEntity(rawEntity: Record<string, unknown>): boolean {
  if (isRecycled(rawEntity) || isRecycled(asObject(rawEntity['block/page']))) return true;

  const seen = new Set<unknown>();
  let parent = asObject(rawEntity['block/parent']);

  while (parent && !seen.has(parent)) {
    if (isRecycled(parent) || isRecycled(asObject(parent['block/page']))) return true;

    seen.add(parent);
    parent = asObject(parent['block/parent']);
  }

  return false;
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Pulled entities with a valid id; anything else in the list is ignored. */
function identifiedEntities(value: unknown): { id: number; entity: Record<string, unknown> }[] {
  return asList(value).flatMap((rawEntity) => {
    const entity = asObject(rawEntity);
    const id = entity ? asInteger(entity['db/id']) : null;
    return entity && id !== null ? [{ id, entity }] : [];
  });
}

function tagsOf(value: unknown): TagRef[] {
  return identifiedEntities(value).map(({ id, entity }) => ({
    id,
    title: asString(entity['block/title']) ?? '',
    ident: asString(entity['db/ident']),
  }));
}

function blockRefsOf(value: unknown): Ref[] {
  return identifiedEntities(value).map(({ id, entity }) => ({
    id,
    title: asString(entity['block/title']) ?? '',
    uuid: asString(entity['block/uuid']),
    isPage: asString(entity['block/name']) !== null,
  }));
}

function propertiesOf(
  rawEntity: Record<string, unknown>,
  propertyInfoByIdent: ReadonlyMap<string, PropertyInfo>,
): PropEntry[] {
  return Object.entries(rawEntity).flatMap(([propertyIdent, rawValue]) => {
    const info = propertyInfoByIdent.get(propertyIdent);
    if (!info) return [];

    const values = (Array.isArray(rawValue) ? rawValue : [rawValue])
      .map((value) => propValue(value, info))
      .filter((value): value is PropValue => value !== null);
    return values.length > 0 ? [{ info, values }] : [];
  });
}

/** Two properties can share a title (yours and a built-in one): the privacy rules see both. */
function rawValuesByTitle(properties: readonly PropEntry[]): Map<string, string[]> {
  const valuesByTitle = new Map<string, string[]>();

  for (const { info, values } of properties) {
    const title = info.title.toLowerCase();
    valuesByTitle.set(title, [...(valuesByTitle.get(title) ?? []), ...values.map((value) => value.raw)]);
  }

  return valuesByTitle;
}

/** A parent pulled as a bare `:db/id` carries nothing to show or to check rules against. */
function parentNodeOf(
  rawEntity: Record<string, unknown>,
  propertyInfoByIdent: ReadonlyMap<string, PropertyInfo>,
): GNode | null {
  const parentEntity = asObject(rawEntity['block/parent']);
  return parentEntity && Object.keys(parentEntity).length > 1 ? toNode(parentEntity, propertyInfoByIdent) : null;
}

/**
 * Turns a pulled map into a GNode. `props` maps property idents to their info;
 * attributes of unknown properties are ignored (and can't match rules).
 */
export function toNode(
  rawEntity: Record<string, unknown>,
  propertyInfoByIdent: ReadonlyMap<string, PropertyInfo>,
): GNode | null {
  const id = asInteger(rawEntity['db/id']);
  if (id === null) return null;
  // A note in the recycle bin is deleted as far as every reader is concerned:
  // it must never reach a model, a search result, an index or a write target.
  if (isRecycledEntity(rawEntity)) return null;

  const properties = propertiesOf(rawEntity, propertyInfoByIdent);
  return {
    id,
    uuid: asString(rawEntity['block/uuid']),
    title: asString(rawEntity['block/title']) ?? '',
    name: asString(rawEntity['block/name']),
    ident: asString(rawEntity['db/ident']),
    pageId: entityId(rawEntity['block/page']),
    parentId: entityId(rawEntity['block/parent']),
    order: asString(rawEntity['block/order']) ?? '',
    journalDay: asInteger(rawEntity['block/journal-day']),
    status: asString(asObject(rawEntity['logseq.property/status'])?.['block/title']),
    tags: tagsOf(rawEntity['block/tags']),
    refs: blockRefsOf(rawEntity['block/refs']),
    props: rawValuesByTitle(properties),
    properties,
    createdAt: asInteger(rawEntity['block/created-at']),
    updatedAt: asInteger(rawEntity['block/updated-at']),
    createdFromProperty: entityId(rawEntity['logseq.property/created-from-property']),
    parent: parentNodeOf(rawEntity, propertyInfoByIdent),
  };
}

/** Pages, journals, tags and properties are top-level entities: no :block/page. */
export function isPage(node: GNode): boolean {
  return node.pageId === null && (node.name !== null || node.ident !== null);
}

/** Parent chain from a recursive pull, nearest first. */
export function chainOf(node: GNode): GNode[] {
  const parentChain: GNode[] = [];
  const visitedIds = new Set<number>([node.id]);
  let parent = node.parent;

  while (parent && !visitedIds.has(parent.id)) {
    parentChain.push(parent);
    visitedIds.add(parent.id);
    parent = parent.parent;
  }

  return parentChain;
}
