import type { GraphPort } from '../contracts/graph-port.ts';
import { isUuid } from '../shared/guards.ts';
import { GraphError, PROPERTIES_QUERY, nodePullPattern, propertyInfo } from './graph-query.ts';
import { sdkResultIds, sdkResultRows } from './sdk-result-normalizer.ts';
import { toNode } from './graph-entities.ts';
import type { GNode, PropertyInfo } from './graph-entities.ts';
import {
  SDK_GRAPH_PAGE_SIZE,
  UUID_BATCH_SIZE,
  asCheckpoint,
  asDay,
  asId,
  assertResultLimit,
  boundedQuery,
  completeIdsInRanges,
  namesFromOption,
  queryParts,
  requireUuid,
  sdkQueryFailure,
  splitIntoChunks,
  uniqueIds,
  uuidWhere,
  PAGE_IDS_QUERY,
  MAX_PAGE_ID_QUERY,
  MAX_PAGE_BLOCK_ID_QUERY,
  PAGE_IDS_IN_RANGE_QUERY,
  PAGE_BLOCK_IDS_IN_RANGE_QUERY,
  PAGES_WITH_CHANGED_BLOCKS_QUERY,
  CHANGED_ENTITIES_QUERY,
  CHANGED_BLOCKS_WITH_TEXT_QUERY,
  SEARCH_BLOCKS_QUERY,
  SEARCH_PAGES_QUERY,
  SEARCH_TAGS_QUERY,
  LIST_TAGS_QUERY,
  TASKS_WITH_STATUS_QUERY,
} from './sdk-graph-queries.ts';
import type { BoundedQuery } from './sdk-graph-queries.ts';

export { SDK_GRAPH_PAGE_SIZE } from './sdk-graph-queries.ts';

const DEFAULT_PROPERTIES_TTL_MS = 60_000;

/** The fixed graph-port subset implemented by Logseq's plugin SDK. */
export type SdkDatabase = {
  datascriptQuery<T = unknown>(query: string, ...inputs: unknown[]): Promise<T>;
};

export type SdkGraphPortOptions = {
  db: SdkDatabase;
  /** Identity only: the adapter always queries the graph currently served by its host. */
  graph: string | null;
  propsTtlMs?: number;
  now?: () => number;
};

/** The current Logseq DB schema stores visible entity text in `:block/title`. */
export const SDK_DB_SCHEMA_QUERY = '[:find (count ?e) :where [?e :block/title _]]';
/** Logseq OG uses `:block/original-name` plus `:block/content`; it needs its own adapter. */
export const SDK_LEGACY_SCHEMA_QUERY = '[:find (count ?e) :where [?e :block/original-name _]]';

type QueryRequest<T> = {
  query: string | BoundedQuery;
  inputs: readonly unknown[];
  mapResult: (result: unknown) => T;
  enforceResultLimit: boolean;
  preserveGraphError: boolean;
};

export type SdkGraphSchema = 'db' | 'legacy' | 'unknown';

export type SdkGraphReadiness = {
  graph: string | null;
  properties: number;
  schema: SdkGraphSchema;
  /** Only the DB schema has the strict, shared normalization contract at this migration stage. */
  supported: boolean;
};

/**
 * Native read adapter. All text goes through `datascriptQuery` inputs. The two exceptions are
 * entity IDs and UUID literals, which are validated before being inserted into a fixed query.
 * SDK maps are normalized before `toNode` sees them, which deliberately discards `content` and
 * `full-title` added by the host.
 */
export class SdkGraphPort implements GraphPort<GNode, PropertyInfo> {
  graph: string | null;
  readonly propsTtlMs: number;
  readonly #db: SdkDatabase;
  readonly #now: () => number;
  #props: Map<string, PropertyInfo> | null = null;
  #propsAt = 0;
  #schema: SdkGraphSchema | null = null;

  constructor(options: SdkGraphPortOptions) {
    this.#db = options.db;
    this.graph = options.graph;
    this.propsTtlMs = options.propsTtlMs ?? DEFAULT_PROPERTIES_TTL_MS;
    this.#now = options.now ?? Date.now;
  }

  async #query<T>(request: QueryRequest<T>): Promise<T> {
    try {
      const { source, maxResults } = queryParts(request.query);
      const result = await this.#db.datascriptQuery(source, ...request.inputs);
      if (request.enforceResultLimit) assertResultLimit(result, maxResults);

      return request.mapResult(result);
    } catch (error) {
      if (request.preserveGraphError && error instanceof GraphError) throw error;

      throw sdkQueryFailure(error);
    }
  }

  async #rows(query: string | BoundedQuery, ...inputs: unknown[]): Promise<Record<string, unknown>[]> {
    return this.#query({
      query,
      inputs,
      mapResult: sdkResultRows,
      enforceResultLimit: true,
      preserveGraphError: true,
    });
  }

  async #queryIds(query: string | BoundedQuery, ...inputs: unknown[]): Promise<number[]> {
    return this.#query({
      query,
      inputs,
      mapResult: (result) => uniqueIds(sdkResultIds(result)),
      enforceResultLimit: true,
      preserveGraphError: true,
    });
  }

  async #hasPositiveCount(query: string): Promise<boolean> {
    return this.#query({
      query,
      inputs: [],
      mapResult: (result) => sdkResultIds(result).some((count) => count > 0),
      enforceResultLimit: false,
      preserveGraphError: false,
    });
  }

  async #pullPattern(recursiveParent: boolean): Promise<{ pattern: string; props: Map<string, PropertyInfo> }> {
    const props = await this.properties();
    return { pattern: nodePullPattern(props, recursiveParent), props };
  }

  /**
   * The old Logseq OG Datascript schema returns `:block/content` instead of the DB-era
   * `:block/title` model. Do not silently reinterpret that field: `content` is deliberately
   * excluded from the new adapter's privacy boundary and needs a separately reviewed legacy
   * adapter before it can be used.
   */
  async schema(): Promise<SdkGraphSchema> {
    if (this.#schema) return this.#schema;
    if (await this.#hasPositiveCount(SDK_DB_SCHEMA_QUERY)) return (this.#schema = 'db');
    if (await this.#hasPositiveCount(SDK_LEGACY_SCHEMA_QUERY)) return (this.#schema = 'legacy');

    return (this.#schema = 'unknown');
  }

  async #requireDbSchema(): Promise<void> {
    const schema = await this.schema();
    if (schema === 'db') return;

    throw new GraphError(
      'unsupported-schema',
      schema === 'legacy'
        ? 'This Logseq build uses the legacy graph schema; native graph reads beta needs a dedicated legacy adapter.'
        : 'This Logseq graph does not expose the DB schema required by native graph reads beta.',
    );
  }

  #toNodes(rows: readonly Record<string, unknown>[], props: ReadonlyMap<string, PropertyInfo>): GNode[] {
    return rows.map((row) => toNode(row, props)).filter((node): node is GNode => node !== null);
  }

  async properties(): Promise<Map<string, PropertyInfo>> {
    await this.#requireDbSchema();
    if (this.#props && this.#now() - this.#propsAt < this.propsTtlMs) return this.#props;

    const loaded = new Map<string, PropertyInfo>();

    for (const row of await this.#rows(PROPERTIES_QUERY)) {
      const info = propertyInfo(row);
      if (info) loaded.set(info.ident, info);
    }

    this.#props = loaded;
    this.#propsAt = this.#now();
    return loaded;
  }

  useGraph(graph: string): void {
    this.graph = graph;
    this.dropPropertyCache();
    this.#schema = null;
  }

  dropPropertyCache(): void {
    this.#props = null;
  }

  async pageByTitle(title: string): Promise<GNode | null> {
    const { pattern, props } = await this.#pullPattern(false);
    const rows = await this.#rows(
      `[:find (pull ?p ${pattern}) :in $ ?name :where [?p :block/name ?name]]`,
      title.toLowerCase(),
    );
    return this.#toNodes(rows, props)[0] ?? null;
  }

  async pageBlocks(pageId: number): Promise<GNode[]> {
    const { pattern, props } = await this.#pullPattern(false);
    const rows = await this.#rows(
      boundedQuery(`[:find (pull ?b ${pattern}) :in $ ?pid :where [?b :block/page ?pid]]`, SDK_GRAPH_PAGE_SIZE),
      asId(pageId),
    );
    return this.#toNodes(rows, props);
  }

  async pageBlocksWithChains(pageId: number): Promise<GNode[]> {
    const { pattern, props } = await this.#pullPattern(true);
    const rows = await this.#rows(
      boundedQuery(`[:find (pull ?b ${pattern}) :in $ ?pid :where [?b :block/page ?pid]]`, SDK_GRAPH_PAGE_SIZE),
      asId(pageId),
    );
    return this.#toNodes(rows, props);
  }

  async indexPageIds(): Promise<number[]> {
    await this.#requireDbSchema();
    return this.#queryIds(boundedQuery(PAGE_IDS_QUERY, SDK_GRAPH_PAGE_SIZE));
  }

  async #maxPageId(): Promise<number | null> {
    const ids = await this.#queryIds(MAX_PAGE_ID_QUERY);
    return ids[0] ?? null;
  }

  async #maxBlockIdForPage(pageId: number): Promise<number | null> {
    const ids = await this.#queryIds(MAX_PAGE_BLOCK_ID_QUERY, asId(pageId));
    return ids[0] ?? null;
  }

  /** Full DB-only page scan for native indexing; ordinary tool reads remain capped at 500. */
  async indexPageIdsComplete(): Promise<number[]> {
    await this.#requireDbSchema();
    const maxId = await this.#maxPageId();
    if (maxId === null) return [];

    return completeIdsInRanges(maxId, (lower, upper) =>
      this.#queryIds(boundedQuery(PAGE_IDS_IN_RANGE_QUERY, SDK_GRAPH_PAGE_SIZE), lower, upper),
    );
  }

  /** Full block scan for one page, used only by the explicit native RAG indexer. */
  async pageBlocksWithChainsComplete(pageId: number): Promise<GNode[]> {
    await this.#requireDbSchema();
    const normalizedPageId = asId(pageId);
    const maxId = await this.#maxBlockIdForPage(normalizedPageId);
    if (maxId === null) return [];

    const ids = await completeIdsInRanges(maxId, (lower, upper) =>
      this.#queryIds(boundedQuery(PAGE_BLOCK_IDS_IN_RANGE_QUERY, SDK_GRAPH_PAGE_SIZE), normalizedPageId, lower, upper),
    );
    return this.byIds(ids);
  }

  async indexChangedPageIds(since: number): Promise<number[]> {
    await this.#requireDbSchema();
    const checkpoint = asCheckpoint(since);
    const [blockIds, entityIds] = await Promise.all([
      this.#queryIds(boundedQuery(PAGES_WITH_CHANGED_BLOCKS_QUERY, SDK_GRAPH_PAGE_SIZE), checkpoint),
      this.#queryIds(boundedQuery(CHANGED_ENTITIES_QUERY, SDK_GRAPH_PAGE_SIZE), checkpoint),
    ]);
    return uniqueIds([...blockIds, ...entityIds]);
  }

  async byIds(ids: readonly number[]): Promise<GNode[]> {
    if (ids.length === 0) return [];

    const requested = ids.map(asId);
    const { pattern, props } = await this.#pullPattern(true);
    const rows: Record<string, unknown>[] = [];

    for (const batch of splitIntoChunks(uniqueIds(requested), SDK_GRAPH_PAGE_SIZE)) {
      rows.push(...(await this.#rows(`[:find (pull ?e ${pattern}) :in $ [?e ...]]`, batch)));
    }

    const rank = new Map(requested.map((id, index) => [id, index]));
    return this.#toNodes(rows, props).sort((first, second) => (rank.get(first.id) ?? 0) - (rank.get(second.id) ?? 0));
  }

  async byUuids(uuids: readonly string[]): Promise<GNode[]> {
    if (uuids.length === 0) return [];

    const requested = uuids.map(requireUuid);
    const { pattern, props } = await this.#pullPattern(true);
    const rows: Record<string, unknown>[] = [];

    for (const batch of splitIntoChunks([...new Set(requested)], UUID_BATCH_SIZE)) {
      rows.push(...(await this.#rows(`[:find (pull ?e ${pattern}) :where ${uuidWhere(batch)}]`)));
    }

    const rank = new Map(requested.map((uuid, index) => [uuid, index]));
    return this.#toNodes(rows, props).sort(
      (first, second) =>
        (rank.get(first.uuid?.toLowerCase() ?? '') ?? 0) - (rank.get(second.uuid?.toLowerCase() ?? '') ?? 0),
    );
  }

  async backlinks(pageId: number, limit: number): Promise<GNode[]> {
    await this.#requireDbSchema();
    const ids = await this.#queryIds(
      boundedQuery('[:find ?b :in $ ?p :where [?b :block/refs ?p]]', limit),
      asId(pageId),
    );
    return this.byIds(ids);
  }

  async withProperty(ident: string, limit: number): Promise<number[]> {
    if (!(await this.properties()).has(ident)) throw new GraphError('bad-property', 'unknown property');

    return this.#queryIds(boundedQuery(`[:find ?b :where [?b :${ident} _]]`, limit));
  }

  async journalByDay(day: number): Promise<GNode | null> {
    const { pattern, props } = await this.#pullPattern(false);
    const rows = await this.#rows(
      `[:find (pull ?e ${pattern}) :in $ ?d :where [?e :block/journal-day ?d]]`,
      asDay(day),
    );
    return this.#toNodes(rows, props)[0] ?? null;
  }

  async changedWith(text: string, since: number): Promise<string[]> {
    await this.#requireDbSchema();
    const rows = await this.#rows(
      boundedQuery(CHANGED_BLOCKS_WITH_TEXT_QUERY, SDK_GRAPH_PAGE_SIZE),
      text,
      asCheckpoint(since),
    );
    return rows
      .map((row) => row['block/uuid'])
      .filter((uuid): uuid is string => typeof uuid === 'string' && isUuid(uuid));
  }

  async searchBlocks(text: string): Promise<number[]> {
    await this.#requireDbSchema();
    return this.#queryIds(boundedQuery(SEARCH_BLOCKS_QUERY, SDK_GRAPH_PAGE_SIZE), text.toLowerCase());
  }

  async searchPages(text: string): Promise<number[]> {
    await this.#requireDbSchema();
    return this.#queryIds(boundedQuery(SEARCH_PAGES_QUERY, SDK_GRAPH_PAGE_SIZE), text.toLowerCase());
  }

  async searchTags(text: string): Promise<number[]> {
    await this.#requireDbSchema();
    return this.#queryIds(boundedQuery(SEARCH_TAGS_QUERY, SDK_GRAPH_PAGE_SIZE), text.toLowerCase());
  }

  async searchProperties(text: string): Promise<number[]> {
    await this.#requireDbSchema();
    const needle = text.toLowerCase();
    return [...(await this.properties()).values()]
      .filter((property) => property.title.toLowerCase().includes(needle))
      .map((property) => property.id);
  }

  async listTags(options: { limit: number }): Promise<number[]> {
    await this.#requireDbSchema();
    return this.#queryIds(boundedQuery(LIST_TAGS_QUERY, options.limit));
  }

  async #tagIds(names: readonly string[]): Promise<number[]> {
    const ids: number[] = [];

    for (const name of names) {
      const candidates = await this.byIds(await this.searchTags(name));
      const exact = candidates.find(
        (candidate) => candidate.title.toLowerCase() === name && candidate.ident?.includes('class/') === true,
      );
      if (!exact) return [];

      ids.push(exact.id);
    }

    return ids;
  }

  async listNodes(options: { limit: number; tags?: string; properties?: string }): Promise<number[]> {
    await this.#requireDbSchema();
    const tagNames = namesFromOption(options.tags);
    const propertyNames = namesFromOption(options.properties);
    const tagIds = await this.#tagIds(tagNames);
    if (tagNames.length > 0 && tagIds.length !== tagNames.length) return [];

    const props = await this.properties();
    const propertyIdents = propertyNames.map(
      (name) => [...props.values()].find((property) => property.title.toLowerCase() === name)?.ident ?? null,
    );
    if (propertyIdents.some((ident) => ident === null)) return [];

    // IDs and property idents come from the graph or strict local parsing, never raw model text.
    const clauses = [
      '[?e :block/title _]',
      ...tagIds.map((id) => `[?e :block/tags ${id}]`),
      ...(propertyIdents as string[]).map((ident) => `[?e :${ident} _]`),
    ];
    return this.#queryIds(boundedQuery(`[:find ?e :where ${clauses.join(' ')}]`, options.limit));
  }

  async listTasks(options: { status?: string; limit: number }): Promise<number[]> {
    await this.#requireDbSchema();

    if (!options.status) {
      return this.#queryIds(boundedQuery('[:find ?b :where [?b :logseq.property/status _]]', options.limit));
    }

    return this.#queryIds(boundedQuery(TASKS_WITH_STATUS_QUERY, options.limit), options.status.toLowerCase());
  }

  async listPages(options: { journalOnly: boolean; limit: number }): Promise<number[]> {
    await this.#requireDbSchema();
    const where = options.journalOnly ? '[?p :block/name _] [?p :block/journal-day _]' : '[?p :block/name _]';
    return this.#queryIds(boundedQuery(`[:find ?p :where ${where}]`, options.limit));
  }

  /** Visible diagnostic fact for a command palette check; it does not return note text. */
  async readiness(): Promise<SdkGraphReadiness> {
    const schema = await this.schema();
    if (schema !== 'db') return { graph: this.graph, properties: 0, schema, supported: false };

    return { graph: this.graph, properties: (await this.properties()).size, schema, supported: true };
  }
}
