import { isRecord, isUuid } from '../../../../core/src/shared/guards.ts';
import { parseJson } from '../../shared/json-utils.ts';
import { decodeFloat16Base64, dotFloat16, encodeFloat16Base64, float16Lookup } from './vector-codec.ts';

/**
 * The RAG index's vectors, held in memory. Parsing shards, decoding float16
 * vectors and scoring a question against every vector are the heavy parts of
 * native RAG, so in the plugin this class runs inside its own worker
 * (`rag-store-worker.ts`) and the plugin frame keeps only page lists and
 * hashes. Tests and non-browser callers use it in-process. It never sees note
 * text: entries are block UUIDs, page ids, fragment numbers, chunk hashes and
 * vectors.
 */

/** Saved with the manifest and every shard; an index of another version is rebuilt. */
export const RAG_STORE_VERSION = 3;

const MAX_HITS = 200;

type StoredItem = { uuid: string; ordinal: number; hash: string; vector: Uint16Array };

/** One fragment in a saved shard. Changing this shape needs a new `RAG_STORE_VERSION`. */
type StoredEntry = { uuid: string; pageId: number; ordinal: number; hash: string; vector: string };

/** What the indexer keeps about a page: where it is stored and its fragments, without vectors. */
export type RagPageMeta = { pageId: number; uuids: string[]; hashes: string[] };

/** A fragment to store: a new vector, or null to keep the vector this page already has for that hash. */
export type RagStoreItem = { uuid: string; ordinal: number; hash: string; vector: Uint16Array | null };

/** The best-scoring fragment of one block. */
export type RagVectorHit = { uuid: string; ordinal: number; score: number };

/** One stored shard, and the pages the manifest assigns to it. */
export type RagShardSource = { shard: number; raw: string | undefined; dims: number; pageIds: readonly number[] };

/** The entries of a stored shard; none for a missing or damaged one. */
function storedEntries(raw: string | undefined): unknown[] {
  const parsed = raw === undefined ? null : parseJson(raw);
  return isRecord(parsed) && Array.isArray(parsed.entries) ? (parsed.entries as unknown[]) : [];
}

function isStoredEntry(value: unknown): value is StoredEntry {
  return (
    isRecord(value) &&
    typeof value.uuid === 'string' &&
    isUuid(value.uuid) &&
    Number.isSafeInteger(value.pageId) &&
    Number.isSafeInteger(value.ordinal) &&
    typeof value.hash === 'string'
  );
}

export class RagVectorStore {
  #pages = new Map<number, { shard: number; items: StoredItem[] }>();

  clear(): void {
    this.#pages.clear();
  }

  /**
   * Adds the entries of one stored shard that belong to `pageIds` (the pages
   * the manifest assigns to this shard) and returns what was loaded per page.
   * A damaged shard or entry is skipped; the indexer compares the counts with
   * its manifest and indexes such a page again.
   */
  loadShard({ shard, raw, dims, pageIds }: RagShardSource): RagPageMeta[] {
    const wanted = new Set(pageIds);
    const loaded = new Map<number, StoredItem[]>();

    for (const entry of storedEntries(raw)) {
      if (!isStoredEntry(entry) || !wanted.has(entry.pageId)) continue;

      const vector = decodeFloat16Base64(entry.vector, dims);
      if (!vector) continue;

      const items = loaded.get(entry.pageId) ?? [];
      items.push({ uuid: entry.uuid.toLowerCase(), ordinal: entry.ordinal, hash: entry.hash, vector });
      loaded.set(entry.pageId, items);
    }

    for (const [pageId, items] of loaded) this.#pages.set(pageId, { shard, items });

    return [...loaded.keys()].map((pageId) => this.#meta(pageId));
  }

  /** Replaces a page's fragments. A null vector reuses the page's previous vector with that hash. */
  setPage(pageId: number, shard: number, items: readonly RagStoreItem[]): void {
    const previous = new Map((this.#pages.get(pageId)?.items ?? []).map((item) => [item.hash, item.vector]));
    const storedItems = items.map((item) => {
      const vector = item.vector ?? previous.get(item.hash);
      if (!vector) throw new Error('Native RAG store has no earlier vector to reuse for this fragment.');

      return { uuid: item.uuid, ordinal: item.ordinal, hash: item.hash, vector };
    });
    if (storedItems.length === 0) this.#pages.delete(pageId);
    else this.#pages.set(pageId, { shard, items: storedItems });
  }

  removePage(pageId: number): void {
    this.#pages.delete(pageId);
  }

  /** The stored form of one shard, or null when no page uses it any more. */
  serialize(shard: number, dims: number): string | null {
    const entries: StoredEntry[] = [];

    for (const [pageId, page] of this.#pages) {
      if (page.shard !== shard) continue;

      for (const item of page.items) {
        entries.push({
          uuid: item.uuid,
          pageId,
          ordinal: item.ordinal,
          hash: item.hash,
          vector: encodeFloat16Base64(item.vector),
        });
      }
    }

    return entries.length === 0 ? null : JSON.stringify({ version: RAG_STORE_VERSION, dims, entries });
  }

  /** Scores every stored fragment and returns each block's best fragment, highest first. */
  search(query: Float32Array, limit: number): RagVectorHit[] {
    const table = float16Lookup();
    const best = new Map<string, { score: number; ordinal: number }>();

    for (const page of this.#pages.values()) {
      for (const item of page.items) {
        const score = dotFloat16(item.vector, query, table);
        if (!Number.isFinite(score)) continue;

        const previous = best.get(item.uuid);
        if (!previous || score > previous.score) best.set(item.uuid, { score, ordinal: item.ordinal });
      }
    }

    return [...best.entries()]
      .sort((first, second) => second[1].score - first[1].score)
      .slice(0, Math.max(0, Math.min(limit, MAX_HITS)))
      .map(([uuid, hit]) => ({ uuid, ordinal: hit.ordinal, score: hit.score }));
  }

  /** Stored fragments in all pages (for tests and status). */
  size(): number {
    let total = 0;
    for (const page of this.#pages.values()) total += page.items.length;
    return total;
  }

  #meta(pageId: number): RagPageMeta {
    const items = this.#pages.get(pageId)?.items ?? [];
    return { pageId, uuids: items.map((item) => item.uuid), hashes: items.map((item) => item.hash) };
  }
}

/**
 * What the indexer needs from a vector store, asynchronously so it can live in
 * a worker. `generation` changes when the store's memory was lost (its worker
 * restarted); the indexer then loads its shards again.
 */
export interface RagVectorStorePort {
  readonly generation: number;
  clear(): Promise<void>;
  loadShard(source: RagShardSource): Promise<RagPageMeta[]>;
  setPage(pageId: number, shard: number, items: readonly RagStoreItem[]): Promise<void>;
  removePage(pageId: number): Promise<void>;
  serialize(shard: number, dims: number): Promise<string | null>;
  search(query: Float32Array, limit: number): Promise<RagVectorHit[]>;
  /** Frees this graph's vectors (when the active graph changes). */
  dispose(): Promise<void>;
}

/** The result as a promise, with a thrown error as a rejection, like a worker call. */
function settled<Result>(operation: () => Result): Promise<Result> {
  return new Promise((resolve) => resolve(operation()));
}

/** The store in the calling thread: for tests and environments without workers. */
export function inProcessRagVectorStore(store = new RagVectorStore()): RagVectorStorePort {
  return {
    generation: 0,
    clear: () => settled(() => store.clear()),
    loadShard: (source) => settled(() => store.loadShard(source)),
    setPage: (pageId, shard, items) => settled(() => store.setPage(pageId, shard, items)),
    removePage: (pageId) => settled(() => store.removePage(pageId)),
    serialize: (shard, dims) => settled(() => store.serialize(shard, dims)),
    search: (query, limit) => settled(() => store.search(query, limit)),
    dispose: () => settled(() => store.clear()),
  };
}
