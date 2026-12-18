/**
 * Runtime-neutral graph-read surface.
 *
 * The Companion implements this with the Logseq CLI today. The plugin will
 * implement it with the SDK. Core callers never receive CLI JSON or raw SDK
 * values: each adapter normalizes them into the same node and property shapes.
 */
export interface GraphPort<TNode, TPropertyInfo> {
  graph: string | null;
  properties(): Promise<ReadonlyMap<string, TPropertyInfo>>;
  useGraph(graph: string): void;
  dropPropertyCache(): void;

  pageByTitle(title: string): Promise<TNode | null>;
  pageBlocks(pageId: number): Promise<TNode[]>;
  pageBlocksWithChains(pageId: number): Promise<TNode[]>;
  indexPageIds(): Promise<number[]>;
  indexChangedPageIds(since: number): Promise<number[]>;
  byIds(ids: readonly number[]): Promise<TNode[]>;
  byUuids(uuids: readonly string[]): Promise<TNode[]>;
  backlinks(pageId: number, limit: number): Promise<TNode[]>;
  withProperty(ident: string, limit: number): Promise<number[]>;
  journalByDay(day: number): Promise<TNode | null>;
  changedWith(text: string, since: number): Promise<string[]>;
  searchBlocks(text: string): Promise<number[]>;
  searchPages(text: string): Promise<number[]>;
  searchTags(text: string): Promise<number[]>;
  searchProperties(text: string): Promise<number[]>;
  listTags(options: { limit: number }): Promise<number[]>;
  listNodes(options: { limit: number; tags?: string; properties?: string }): Promise<number[]>;
  listTasks(options: { status?: string; limit: number }): Promise<number[]>;
  listPages(options: { journalOnly: boolean; limit: number }): Promise<number[]>;
}
