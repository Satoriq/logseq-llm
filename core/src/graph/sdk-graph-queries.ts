import { MAX_QUOTED_TEXT_CHARS } from '../shared/text-limits.ts';
import { isUuid } from '../shared/guards.ts';
import { isJournalDayInRange } from '../shared/journal-day.ts';
import { GraphError } from './graph-query.ts';
import { sdkResultTupleCount } from './sdk-result-normalizer.ts';

/** Query limits, input validation and fixed Datalog builders for the SDK graph adapter. */

/**
 * The most result tuples a beta native read accepts. The tested DB host ignores Datalog
 * `:limit`; until it exposes a verified pagination contract, overflow fails closed rather than
 * silently treating an unbounded query as paginated.
 */
export const SDK_GRAPH_PAGE_SIZE = 500;
export const UUID_BATCH_SIZE = 100;

export type BoundedQuery = {
  source: string;
  maxResults: number;
};

export function asId(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new GraphError('bad-id', 'invalid entity id');

  return value;
}

export function asDay(value: number): number {
  if (!isJournalDayInRange(value)) {
    throw new GraphError('bad-day', 'invalid journal day');
  }

  return value;
}

export function asCheckpoint(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new GraphError('bad-time', 'invalid index checkpoint');

  return value;
}

function queryLimit(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new GraphError('bad-limit', 'invalid result limit');

  return Math.min(value, SDK_GRAPH_PAGE_SIZE);
}

export function boundedQuery(source: string, limit: number): BoundedQuery {
  return { source, maxResults: queryLimit(limit) };
}

export function queryParts(query: string | BoundedQuery): BoundedQuery {
  return typeof query === 'string' ? { source: query, maxResults: SDK_GRAPH_PAGE_SIZE } : query;
}

export function assertResultLimit(result: unknown, maxResults: number): void {
  if (sdkResultTupleCount(result) > maxResults) {
    throw new GraphError('result-limit', 'Native graph read exceeded the beta response limit.');
  }
}

export function sdkQueryFailure(error: unknown): GraphError {
  const message = error instanceof Error && error.message.trim() !== '' ? error.message : 'Logseq DB query failed';
  return new GraphError('sdk', message);
}

export function uniqueIds(ids: readonly number[]): number[] {
  return [...new Set(ids.filter((id) => Number.isSafeInteger(id)))];
}

export function splitIntoChunks<T>(values: readonly T[], size: number): T[][] {
  const output: T[][] = [];
  for (let index = 0; index < values.length; index += size) output.push(values.slice(index, index + size));
  return output;
}

export function requireUuid(uuid: string): string {
  if (!isUuid(uuid)) throw new GraphError('bad-uuid', `not a UUID: ${uuid.slice(0, MAX_QUOTED_TEXT_CHARS)}`);

  return uuid.toLowerCase();
}

export function uuidLiteral(uuid: string): string {
  return `#uuid "${requireUuid(uuid)}"`;
}

/** A fixed Datalog disjunction whose only interpolations are validated UUID literals. */
export function uuidWhere(uuids: readonly string[]): string {
  return `(or ${uuids.map((uuid) => `[?e :block/uuid ${uuidLiteral(uuid)}]`).join(' ')})`;
}

export function namesFromOption(value: string | undefined): string[] {
  if (!value) return [];

  return [
    ...new Set(
      value
        .split(',')
        .map((item) => item.trim().toLowerCase())
        .filter((item) => item !== ''),
    ),
  ];
}

export const PAGE_IDS_QUERY = '[:find ?p :where [?b :block/page ?p]]';
export const MAX_PAGE_ID_QUERY = '[:find (max ?p) :where [?b :block/page ?p]]';
export const MAX_PAGE_BLOCK_ID_QUERY = '[:find (max ?b) :in $ ?p :where [?b :block/page ?p]]';
export const PAGE_IDS_IN_RANGE_QUERY =
  '[:find ?p :in $ ?lower ?upper :where [?b :block/page ?p] [(> ?p ?lower)] [(<= ?p ?upper)]]';
export const PAGE_BLOCK_IDS_IN_RANGE_QUERY =
  '[:find ?b :in $ ?page ?lower ?upper :where [?b :block/page ?page] [(> ?b ?lower)] [(<= ?b ?upper)]]';
export const PAGES_WITH_CHANGED_BLOCKS_QUERY =
  '[:find ?p :in $ ?since :where [?b :block/page ?p] [?b :block/updated-at ?at] [(>= ?at ?since)]]';
export const CHANGED_ENTITIES_QUERY = '[:find ?e :in $ ?since :where [?e :block/updated-at ?at] [(>= ?at ?since)]]';
export const CHANGED_BLOCKS_WITH_TEXT_QUERY =
  '[:find (pull ?b [:block/uuid]) :in $ ?text ?since :where [?b :block/title ?t] [(clojure.string/includes? ?t ?text)] [?b :block/updated-at ?at] [(>= ?at ?since)]]';
export const SEARCH_BLOCKS_QUERY =
  '[:find ?b :in $ ?text :where [?b :block/title ?title] [(clojure.string/includes? (clojure.string/lower-case ?title) ?text)]]';
export const SEARCH_PAGES_QUERY =
  '[:find ?p :in $ ?text :where [?p :block/name ?name] [(clojure.string/includes? ?name ?text)]]';
export const SEARCH_TAGS_QUERY =
  '[:find ?tag :in $ ?text :where [?tag :db/ident ?ident] [(clojure.string/includes? ?ident "class/")] [?tag :block/title ?title] [(clojure.string/includes? (clojure.string/lower-case ?title) ?text)]]';
export const LIST_TAGS_QUERY =
  '[:find ?tag :where [?tag :db/ident ?ident] [(clojure.string/includes? ?ident "class/")]]';
export const TASKS_WITH_STATUS_QUERY =
  '[:find ?b :in $ ?status :where [?b :logseq.property/status ?state] [?state :block/title ?title] [(= (clojure.string/lower-case ?title) ?status)]]';

/** True when a range read was too large and can still be split in two. */
function canSplitRange(error: unknown, lowerExclusive: number, upperInclusive: number): boolean {
  return error instanceof GraphError && error.code === 'result-limit' && upperInclusive > lowerExclusive + 1;
}

/**
 * The DB host currently ignores Datalog's :limit. Rather than declaring a
 * graph with >500 results unsupported, split a numeric entity-id range until
 * every individual query is inside the existing response safety cap.
 */
export async function completeIdsInRanges(
  maxId: number,
  idsForRange: (lowerExclusive: number, upperInclusive: number) => Promise<number[]>,
): Promise<number[]> {
  if (!Number.isSafeInteger(maxId) || maxId < 0) return [];

  const output = new Set<number>();

  const visit = async (lowerExclusive: number, upperInclusive: number): Promise<void> => {
    try {
      for (const id of await idsForRange(lowerExclusive, upperInclusive)) output.add(id);
    } catch (error) {
      if (!canSplitRange(error, lowerExclusive, upperInclusive)) throw error;

      const middle = lowerExclusive + Math.floor((upperInclusive - lowerExclusive) / 2);
      await visit(lowerExclusive, middle);
      await visit(middle, upperInclusive);
    }
  };

  await visit(-1, maxId);
  return [...output].sort((first, second) => first - second);
}
