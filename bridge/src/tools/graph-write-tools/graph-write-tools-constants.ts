import { plural } from '../../../../core/src/shared/text-format.ts';

/** The heading of each write's approval card. */
export const WRITE_CARD_TITLE = {
  addTask: 'Add a task',
  createPage: 'Create a page',
  hidePage: 'Hide a page from every model',
  keepPageLocal: 'Keep a page away from cloud models',
  deleteBlocks: (count: number) => `Delete ${count} ${plural(count, 'block')}`,
  deletePages: (count: number) => `Delete ${count} ${plural(count, 'page')}`,
  moveBlocks: (count: number) => (count === 1 ? 'Move a block' : `Move ${count} blocks`),
  renamePage: 'Rename a page',
  updatePage: 'Change page tags or properties',
  updatePages: (count: number) => `Change tags or properties on ${count} pages`,
  createTag: 'Create a tag',
  updateTag: 'Change a tag schema',
  createProperty: 'Create a property',
  updateProperty: 'Change a property schema',
  updateMemory: 'Update a memory',
  remember: 'Remember',
  forgetMemory: 'Forget a memory',
  saveChat: (count: number) => `Save ${count} ${plural(count, 'message')} to a page`,
} as const;

export const MAX_TAG_EDITS = 20;
export const MAX_PROPERTY_EDITS = 20;
export const MAX_PROPERTY_VALUES = 50;
export const MAX_PROPERTY_NAME_CHARS = 200;
export const MAX_SCHEMA_PROPERTIES = 30;
export const MAX_MOVES = 50;
export const MAX_REMOVED_PAGE_TITLE_CHARS = 200;
export const MAX_MEMORY_LINE_CHARS = 500;
export const MAX_TOPIC_CHARS = 60;
/** Same-named tags read back when one is looked up by name. */
export const MAX_TAG_CANDIDATES = 100;
/** A rejected value is quoted back to the model up to this length. */
export const MAX_ECHOED_VALUE_CHARS = 60;
/** Stays within the integers a JavaScript number holds exactly. */
export const MAX_NUMBER_MAGNITUDE = 1e15;
/** "Title (50)" is the last free name tried for a new page. */
export const MAX_TITLE_SUFFIX = 50;
/** Edits in one card: enough to tag or retag a large set of blocks at once. */
export const MAX_BLOCK_EDITS = 200;
/** Page updates in one card. */
export const MAX_PAGE_UPDATES = 100;
/** Blocks or pages deleted in one card. */
export const MAX_REMOVE = 100;

export const LINE_BREAK_WITH_PADDING = /\s*\n\s*/g;
export const PUBLISHING_PROPERTY = /publish/u;
