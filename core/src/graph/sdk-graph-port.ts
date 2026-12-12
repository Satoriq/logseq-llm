import type { GraphPort } from '../contracts/graph-port.ts';
import { GraphError, PROPERTIES_QUERY, isUuid, nodePullPattern, propertyInfo } from './graph-query.ts';
import { sdkResultIds, sdkResultRows, sdkResultTupleCount } from './sdk-result-normalizer.ts';
import { toNode } from './graph-entities.ts';
import type { GNode, PropertyInfo } from './graph-entities.ts';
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

/**
 * The most result tuples a beta native read accepts. The tested DB host ignores Datalog
 * `:limit`; until it exposes a verified pagination contract, overflow fails closed rather than
 * silently treating an unbounded query as paginated.
 */
export const SDK_GRAPH_PAGE_SIZE = 500;
/** The current Logseq DB schema stores visible entity text in `:block/title`. */
export const SDK_DB_SCHEMA_QUERY = '[:find (count ?e) :where [?e :block/title _]]';
/** Logseq OG uses `:block/original-name` plus `:block/content`; it needs its own adapter. */
export const SDK_LEGACY_SCHEMA_QUERY = '[:find (count ?e) :where [?e :block/original-name _]]';
const UUID_BATCH_SIZE = 100;

type BoundedQuery = {
  source: string;
  maxResults: number;
};

export type SdkGraphSchema = 'db' | 'legacy' | 'unknown';

export type SdkGraphReadiness = {
  graph: string | null;
  properties: number;
  schema: SdkGraphSchema;
  /** Only the DB schema has the strict, shared normalization contract at this migration stage. */
  supported: boolean;
};

function asId(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new GraphError('bad-id', 'invalid entity id');
  return value;
}

function asDay(value: number): number {
  if (!Number.isSafeInteger(value) || value < 10000101 || value > 99991231) throw new GraphError('bad-day', 'invalid journal day');
  return value;
}

function asCheckpoint(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new GraphError('bad-time', 'invalid index checkpoint');
  return value;
}

function queryLimit(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new GraphError('bad-limit', 'invalid result limit');
  return Math.min(value, SDK_GRAPH_PAGE_SIZE);
}

function boundedQuery(source: string, limit: number): BoundedQuery {
  return { source, maxResults: queryLimit(limit) };
}

function queryParts(query: string | BoundedQuery): BoundedQuery {
  return typeof query === 'string' ? { source: query, maxResults: SDK_GRAPH_PAGE_SIZE } : query;
}

function assertResultLimit(result: unknown, maxResults: number): void {
  if (sdkResultTupleCount(result) > maxResults) {
    throw new GraphError('result-limit', 'Native graph read exceeded the beta response limit.');
  }
}

function uniqueIds(ids: readonly number[]): number[] {
  return [...new Set(ids.filter((id) => Number.isSafeInteger(id)))];
}

function chunks<T>(values: readonly T[], size: number): T[][] {
  const output: T[][] = [];
  for (let index = 0; index < values.length; index += size) output.push(values.slice(index, index + size));
  return output;
}

function uuidLiteral(uuid: string): string {
  if (!isUuid(uuid)) throw new GraphError('bad-uuid', `not a UUID: ${uuid.slice(0, 40)}`);
  return `#uuid "${uuid.toLowerCase()}"`;
}

/** A fixed Datalog disjunction whose only interpolations are validated UUID literals. */
function uuidWhere(uuids: readonly string[]): string {
  return `(or ${uuids.map((uuid) => `[?e :block/uuid ${uuidLiteral(uuid)}]`).join(' ')})`;
}

function namesFromOption(value: string | undefined): string[] {
  if (!value) return [];
  return [...new Set(value.split(',').map((item) => item.trim().toLowerCase()).filter((item) => item !== ''))];
}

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
    this.propsTtlMs = options.propsTtlMs ?? 60_000;
    this.#now = options.now ?? Date.now;
  }

  async #rows(query: string | BoundedQuery, ...inputs: unknown[]): Promise<Record<string, unknown>[]> {
    try {
      const { source, maxResults } = queryParts(query);
      const result = await this.#db.datascriptQuery(source, ...inputs);
      assertResultLimit(result, maxResults);
      return sdkResultRows(result);
    } catch (error) {
      if (error instanceof GraphError) throw error;
      const message = error instanceof Error && error.message.trim() !== '' ? error.message : 'Logseq DB query failed';
      throw new GraphError('sdk', message);
    }
  }

  async #ids(query: string | BoundedQuery, ...inputs: unknown[]): Promise<number[]> {
    try {
      const { source, maxResults } = queryParts(query);
      const result = await this.#db.datascriptQuery(source, ...inputs);
      assertResultLimit(result, maxResults);
      return uniqueIds(sdkResultIds(result));
    } catch (error) {
      if (error instanceof GraphError) throw error;
      const message = error instanceof Error && error.message.trim() !== '' ? error.message : 'Logseq DB query failed';
      throw new GraphError('sdk', message);
    }
  }

  async #hasPositiveCount(query: string): Promise<boolean> {
    try {
      return sdkResultIds(await this.#db.datascriptQuery(query)).some((count) => count > 0);
    } catch (error) {
      const message = error instanceof Error && error.message.trim() !== '' ? error.message : 'Logseq DB query failed';
      throw new GraphError('sdk', message);
    }
  }

  async #pattern(recursiveParent: boolean): Promise<{ pattern: string; props: Map<string, PropertyInfo> }> {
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

  #nodes(rows: readonly Record<string, unknown>[], props: ReadonlyMap<string, PropertyInfo>): GNode[] {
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

  use(graph: string): void {
    this.graph = graph;
    this.dropPropertyCache();
    this.#schema = null;
  }

  dropPropertyCache(): void {
    this.#props = null;
  }

  async pageByTitle(title: string): Promise<GNode | null> {
    const { pattern, props } = await this.#pattern(false);
    const rows = await this.#rows(`[:find (pull ?p ${pattern}) :in $ ?name :where [?p :block/name ?name]]`, title.toLowerCase());
    return this.#nodes(rows, props)[0] ?? null;
  }

  async pageBlocks(pageId: number): Promise<GNode[]> {
    const { pattern, props } = await this.#pattern(false);
    const rows = await this.#rows(boundedQuery(`[:find (pull ?b ${pattern}) :in $ ?pid :where [?b :block/page ?pid]]`, SDK_GRAPH_PAGE_SIZE), asId(pageId));
    return this.#nodes(rows, props);
  }

  async pageBlocksWithChains(pageId: number): Promise<GNode[]> {
    const { pattern, props } = await this.#pattern(true);
    const rows = await this.#rows(boundedQuery(`[:find (pull ?b ${pattern}) :in $ ?pid :where [?b :block/page ?pid]]`, SDK_GRAPH_PAGE_SIZE), asId(pageId));
    return this.#nodes(rows, props);
  }

  async indexPageIds(): Promise<number[]> {
    await this.#requireDbSchema();
    return this.#ids(boundedQuery('[:find ?p :where [?b :block/page ?p]]', SDK_GRAPH_PAGE_SIZE));
  }

  async #maxPageId(): Promise<number | null> {
    const ids = await this.#ids('[:find (max ?p) :where [?b :block/page ?p]]');
    return ids[0] ?? null;
  }

  async #maxBlockIdForPage(pageId: number): Promise<number | null> {
    const ids = await this.#ids('[:find (max ?b) :in $ ?p :where [?b :block/page ?p]]', asId(pageId));
    return ids[0] ?? null;
  }

  /**
   * The DB host currently ignores Datalog's :limit. Rather than declaring a
   * graph with >500 results unsupported, split a numeric entity-id range until
   * every individual query is inside the existing response safety cap.
   */
  async #completeIdsInRanges(
    maxId: number,
    idsForRange: (lowerExclusive: number, upperInclusive: number) => Promise<number[]>,
  ): Promise<number[]> {
    if (!Number.isSafeInteger(maxId) || maxId < 0) return [];
    const output = new Set<number>();
    const visit = async (lowerExclusive: number, upperInclusive: number): Promise<void> => {
      try {
        for (const id of await idsForRange(lowerExclusive, upperInclusive)) output.add(id);
      } catch (error) {
        if (!(error instanceof GraphError) || error.code !== 'result-limit') throw error;
        if (upperInclusive <= lowerExclusive + 1) throw error;
        const middle = lowerExclusive + Math.floor((upperInclusive - lowerExclusive) / 2);
        await visit(lowerExclusive, middle);
        await visit(middle, upperInclusive);
      }
    };
    await visit(-1, maxId);
    return [...output].sort((first, second) => first - second);
  }

  /** Full DB-only page scan for native indexing; ordinary tool reads remain capped at 500. */
  async indexPageIdsComplete(): Promise<number[]> {
    await this.#requireDbSchema();
    const maxId = await this.#maxPageId();
    if (maxId === null) return [];
    return this.#completeIdsInRanges(maxId, (lower, upper) =>
      this.#ids(
        boundedQuery('[:find ?p :in $ ?lower ?upper :where [?b :block/page ?p] [(> ?p ?lower)] [(<= ?p ?upper)]]', SDK_GRAPH_PAGE_SIZE),
        lower,
        upper,
      ),
    );
  }

  /** Full block scan for one page, used only by the explicit native RAG indexer. */
  async pageBlocksWithChainsComplete(pageId: number): Promise<GNode[]> {
    await this.#requireDbSchema();
    const normalizedPageId = asId(pageId);
    const maxId = await this.#maxBlockIdForPage(normalizedPageId);
    if (maxId === null) return [];
    const ids = await this.#completeIdsInRanges(maxId, (lower, upper) =>
      this.#ids(
        boundedQuery('[:find ?b :in $ ?page ?lower ?upper :where [?b :block/page ?page] [(> ?b ?lower)] [(<= ?b ?upper)]]', SDK_GRAPH_PAGE_SIZE),
        normalizedPageId,
        lower,
        upper,
      ),
    );
    return this.byIds(ids);
  }

  async indexChangedPageIds(since: number): Promise<number[]> {
    await this.#requireDbSchema();
    const checkpoint = asCheckpoint(since);
    const [blockIds, entityIds] = await Promise.all([
      this.#ids(boundedQuery('[:find ?p :in $ ?since :where [?b :block/page ?p] [?b :block/updated-at ?at] [(>= ?at ?since)]]', SDK_GRAPH_PAGE_SIZE), checkpoint),
      this.#ids(boundedQuery('[:find ?e :in $ ?since :where [?e :block/updated-at ?at] [(>= ?at ?since)]]', SDK_GRAPH_PAGE_SIZE), checkpoint),
    ]);
    return uniqueIds([...blockIds, ...entityIds]);
  }

  async byIds(ids: readonly number[]): Promise<GNode[]> {
    if (ids.length === 0) return [];
    const requested = ids.map(asId);
    const { pattern, props } = await this.#pattern(true);
    const rows: Record<string, unknown>[] = [];
    for (const batch of chunks(uniqueIds(requested), SDK_GRAPH_PAGE_SIZE)) {
      rows.push(...(await this.#rows(`[:find (pull ?e ${pattern}) :in $ [?e ...]]`, batch)));
    }
    const rank = new Map(requested.map((id, index) => [id, index]));
    return this.#nodes(rows, props).sort((first, second) => (rank.get(first.id) ?? 0) - (rank.get(second.id) ?? 0));
  }

  async byUuids(uuids: readonly string[]): Promise<GNode[]> {
    if (uuids.length === 0) return [];
    const requested = uuids.map((uuid) => {
      if (!isUuid(uuid)) throw new GraphError('bad-uuid', `not a UUID: ${uuid.slice(0, 40)}`);
      return uuid.toLowerCase();
    });
    const { pattern, props } = await this.#pattern(true);
    const rows: Record<string, unknown>[] = [];
    for (const batch of chunks([...new Set(requested)], UUID_BATCH_SIZE)) {
      rows.push(...(await this.#rows(`[:find (pull ?e ${pattern}) :where ${uuidWhere(batch)}]`)));
    }
    const rank = new Map(requested.map((uuid, index) => [uuid, index]));
    return this.#nodes(rows, props).sort((first, second) => (rank.get(first.uuid?.toLowerCase() ?? '') ?? 0) - (rank.get(second.uuid?.toLowerCase() ?? '') ?? 0));
  }

  async backlinks(pageId: number, limit: number): Promise<GNode[]> {
    await this.#requireDbSchema();
    const ids = await this.#ids(boundedQuery('[:find ?b :in $ ?p :where [?b :block/refs ?p]]', limit), asId(pageId));
    return this.byIds(ids);
  }

  async withProperty(ident: string, limit: number): Promise<number[]> {
    if (!(await this.properties()).has(ident)) throw new GraphError('bad-property', 'unknown property');
    return this.#ids(boundedQuery(`[:find ?b :where [?b :${ident} _]]`, limit));
  }

  async journalByDay(day: number): Promise<GNode | null> {
    const { pattern, props } = await this.#pattern(false);
    const rows = await this.#rows(`[:find (pull ?e ${pattern}) :in $ ?d :where [?e :block/journal-day ?d]]`, asDay(day));
    return this.#nodes(rows, props)[0] ?? null;
  }

  async changedWith(text: string, since: number): Promise<string[]> {
    await this.#requireDbSchema();
    const rows = await this.#rows(
      boundedQuery('[:find (pull ?b [:block/uuid]) :in $ ?text ?since :where [?b :block/title ?t] [(clojure.string/includes? ?t ?text)] [?b :block/updated-at ?at] [(>= ?at ?since)]]', SDK_GRAPH_PAGE_SIZE),
      text,
      asCheckpoint(since),
    );
    return rows.map((row) => row['block/uuid']).filter((uuid): uuid is string => typeof uuid === 'string' && isUuid(uuid));
  }

  async searchBlocks(text: string): Promise<number[]> {
    await this.#requireDbSchema();
    return this.#ids(
      boundedQuery('[:find ?b :in $ ?text :where [?b :block/title ?title] [(clojure.string/includes? (clojure.string/lower-case ?title) ?text)]]', SDK_GRAPH_PAGE_SIZE),
      text.toLowerCase(),
    );
  }

  async searchPages(text: string): Promise<number[]> {
    await this.#requireDbSchema();
    return this.#ids(
      boundedQuery('[:find ?p :in $ ?text :where [?p :block/name ?name] [(clojure.string/includes? ?name ?text)]]', SDK_GRAPH_PAGE_SIZE),
      text.toLowerCase(),
    );
  }

  async searchTags(text: string): Promise<number[]> {
    await this.#requireDbSchema();
    return this.#ids(
      boundedQuery('[:find ?tag :in $ ?text :where [?tag :db/ident ?ident] [(clojure.string/includes? ?ident "class/")] [?tag :block/title ?title] [(clojure.string/includes? (clojure.string/lower-case ?title) ?text)]]', SDK_GRAPH_PAGE_SIZE),
      text.toLowerCase(),
    );
  }

  async searchProperties(text: string): Promise<number[]> {
    await this.#requireDbSchema();
    const needle = text.toLowerCase();
    return [...(await this.properties()).values()].filter((property) => property.title.toLowerCase().includes(needle)).map((property) => property.id);
  }

  async listTags(options: { limit: number }): Promise<number[]> {
    await this.#requireDbSchema();
    return this.#ids(boundedQuery('[:find ?tag :where [?tag :db/ident ?ident] [(clojure.string/includes? ?ident "class/")]]', options.limit));
  }

  async #tagIds(names: readonly string[]): Promise<number[]> {
    const ids: number[] = [];
    for (const name of names) {
      const candidates = await this.byIds(await this.searchTags(name));
      const exact = candidates.find((candidate) => candidate.title.toLowerCase() === name && candidate.ident?.includes('class/') === true);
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
    const propertyIdents = propertyNames.map((name) => [...props.values()].find((property) => property.title.toLowerCase() === name)?.ident ?? null);
    if (propertyIdents.some((ident) => ident === null)) return [];
    // IDs and property idents come from the graph or strict local parsing, never raw model text.
    const clauses = ['[?e :block/title _]', ...tagIds.map((id) => `[?e :block/tags ${id}]`), ...(propertyIdents as string[]).map((ident) => `[?e :${ident} _]`)];
    return this.#ids(boundedQuery(`[:find ?e :where ${clauses.join(' ')}]`, options.limit));
  }

  async listTasks(options: { status?: string; limit: number }): Promise<number[]> {
    await this.#requireDbSchema();
    if (!options.status) return this.#ids(boundedQuery('[:find ?b :where [?b :logseq.property/status _]]', options.limit));
    return this.#ids(
      boundedQuery('[:find ?b :in $ ?status :where [?b :logseq.property/status ?state] [?state :block/title ?title] [(= (clojure.string/lower-case ?title) ?status)]]', options.limit),
      options.status.toLowerCase(),
    );
  }

  async listPages(options: { journalOnly: boolean; limit: number }): Promise<number[]> {
    await this.#requireDbSchema();
    const where = options.journalOnly ? '[?p :block/name _] [?p :block/journal-day _]' : '[?p :block/name _]';
    return this.#ids(boundedQuery(`[:find ?p :where ${where}]`, options.limit));
  }

  /** Visible diagnostic fact for a command palette check; it does not return note text. */
  async readiness(): Promise<SdkGraphReadiness> {
    const schema = await this.schema();
    if (schema !== 'db') return { graph: this.graph, properties: 0, schema, supported: false };
    return { graph: this.graph, properties: (await this.properties()).size, schema, supported: true };
  }
}

