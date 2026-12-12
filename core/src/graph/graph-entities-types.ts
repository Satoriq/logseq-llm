export type TagRef = { id: number; title: string; ident: string | null };
export type Ref = { id: number; title: string; uuid: string | null; isPage: boolean };

export type GNode = {
  id: number;
  uuid: string | null;
  title: string;
  /** Lower-cased page name; only pages have one. */
  name: string | null;
  /** Set for tags, properties and built-in entities. */
  ident: string | null;
  pageId: number | null;
  parentId: number | null;
  order: string;
  journalDay: number | null;
  /** Task status title (e.g. "Todo"), when the block is a task. */
  status: string | null;
  tags: TagRef[];
  refs: Ref[];
  /** Lower-cased property title → raw value texts. */
  props: Map<string, string[]>;
  /** The same properties with types and link targets, for display and edits (graph order). */
  properties: PropEntry[];
  /** Milliseconds since 1970 (block/created-at, block/updated-at). */
  createdAt: number | null;
  updatedAt: number | null;
  /** Set for the hidden value blocks Logseq creates for text properties. */
  createdFromProperty: number | null;
  /** From a recursive parent pull: the parent chain, nearest first (the page is last). */
  parent: GNode | null;
};

export type PropertyInfo = {
  id: number;
  ident: string;
  title: string;
  /** "default", "number", "checkbox", "date", "datetime", "url", "node", ... (null if unknown). */
  type: string | null;
  /** Cardinality many: the value is a set. */
  many: boolean;
  /** Logseq's own property (logseq.property/..., block/alias), not one the user made. */
  builtIn: boolean;
  /** Fixed choices ("closed values"), in their order. Empty when any value is allowed. */
  choices: { id: number; title: string }[];
};

export type PropValue = {
  /** What the user sees: the text, number, true/false, date, or the linked page's title. */
  text: string;
  /** What the privacy rules compare (titles, as before; dates as the journal page title). */
  raw: string;
  /** A page/block/journal this value links to (checked against the privacy rules before showing). */
  target: Ref | null;
  /** Links inside a text value (redacted like links in block text). */
  refs: Ref[];
};

export type PropEntry = { info: PropertyInfo; values: PropValue[] };

