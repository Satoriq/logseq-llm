import { isRecord } from '../../../../core/src/shared/guards.ts';
import { LEADING_HASH, PAGE_LINK_WRAPPER } from '../../../../core/src/shared/text-patterns.ts';
import { assertOnlyFields } from '../reviewed-write/index.ts';
import { ToolInputError } from '../tool-runner/index.ts';

/** As in the Bridge's update_blocks / update_page: a large tag run still fits one card. */
export const MAX_METADATA_BLOCKS = 200;
export const MAX_METADATA_PAGES = 100;
const MAX_NAMES = 20;

const FIELDS = ['blocks', 'pages', 'add_tags', 'remove_tags', 'set_properties', 'remove_properties'];

/** The model's arguments, checked for shape only; names are resolved against the graph later. */
export type MetadataRequest = {
  blockRefs: unknown[];
  pageTitles: unknown[];
  addTags: string[];
  removeTags: string[];
  setProperties: [name: string, value: unknown][];
  removeProperties: string[];
};

function parseList(raw: unknown, max: number, message: string): unknown[] {
  const list = raw ?? [];
  if (!Array.isArray(list) || list.length > max) throw new ToolInputError(message);

  return list;
}

function parseNames(raw: unknown, field: string): string[] {
  const message = `"${field}" must be a list of at most ${MAX_NAMES} names`;
  const names = parseList(raw, MAX_NAMES, message).map((entry) => {
    if (typeof entry !== 'string') throw new ToolInputError(message);

    return entry.trim().replace(LEADING_HASH, '').replace(PAGE_LINK_WRAPPER, '$1').trim();
  });
  return [...new Set(names.filter((name) => name !== ''))];
}

function parseSets(raw: unknown): [name: string, value: unknown][] {
  const sets = raw === undefined ? {} : raw;

  if (!isRecord(sets) || Object.keys(sets).length > MAX_NAMES) {
    throw new ToolInputError(`"set_properties" maps at most ${MAX_NAMES} property names to values`);
  }

  return Object.entries(sets);
}

function assertHasWork(request: MetadataRequest): void {
  const { addTags, removeTags, setProperties, removeProperties } = request;

  if ([addTags, removeTags, setProperties, removeProperties].every((changes) => changes.length === 0)) {
    throw new ToolInputError('Nothing to change: give add_tags, remove_tags, set_properties or remove_properties.');
  }

  const removed = new Set(removeTags.map((name) => name.toLowerCase()));

  if (addTags.some((name) => removed.has(name.toLowerCase()))) {
    throw new ToolInputError('A tag cannot be both added and removed.');
  }
}

export function parseMetadataRequest(args: Record<string, unknown>): MetadataRequest {
  assertOnlyFields(args, FIELDS, (field) => `update_tags_and_properties has no "${field}" field`);
  const blockRefs = parseList(
    args.blocks,
    MAX_METADATA_BLOCKS,
    `"blocks" is a list of at most ${MAX_METADATA_BLOCKS} block_ref values`,
  );
  const pageTitles = parseList(
    args.pages,
    MAX_METADATA_PAGES,
    `"pages" is a list of at most ${MAX_METADATA_PAGES} page titles`,
  );
  if (blockRefs.length + pageTitles.length === 0) throw new ToolInputError('Give "blocks", "pages" or both.');

  const request: MetadataRequest = {
    blockRefs,
    pageTitles,
    addTags: parseNames(args.add_tags, 'add_tags'),
    removeTags: parseNames(args.remove_tags, 'remove_tags'),
    removeProperties: parseNames(args.remove_properties, 'remove_properties'),
    setProperties: parseSets(args.set_properties ?? undefined),
  };
  assertHasWork(request);
  return request;
}
