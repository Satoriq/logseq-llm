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

const STORE_VERSION = 2;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const MAX_HITS = 200;

type StoredItem = { uuid: string; ordinal: number; hash: string; vector: Uint16Array };
type StoredEntry = { u: string; p: number; o: number; h: string; v: string };

/** What the indexer keeps about a page: where it is stored and its fragments, without vectors. */
export type RagPageMeta = { pageId: number; uuids: string[]; hashes: string[] };
/** A fragment to store: a new vector, or null to keep the vector this page already has for that hash. */
export type RagStoreItem = { uuid: string; ordinal: number; hash: string; vector: Uint16Array | null };
/** The best-scoring fragment of one block. */
export type RagVectorHit = { uuid: string; ordinal: number; score: number };

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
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
  loadShard(shard: number, raw: string | undefined, dims: number, pageIds: readonly number[]): RagPageMeta[] {
    if (raw === undefined) return [];
    let entries: unknown;
    try {
      entries = record(JSON.parse(raw))?.entries;
    } catch {
      return [];
    }
    if (!Array.isArray(entries)) return [];
    const wanted = new Set(pageIds);
    const loaded = new Set<number>();
    for (const value of entries) {
      const entry = record(value) as Partial<StoredEntry> | null;
      if (!entry || typeof entry.u !== 'string' || !UUID.test(entry.u) || !Number.isSafeInteger(entry.p) || !Number.isSafeInteger(entry.o) || typeof entry.h !== 'string') continue;
      const pageId = entry.p as number;
      if (!wanted.has(pageId)) continue;
      const vector = decodeFloat16Base64(entry.v, dims);
      if (!vector) continue;
      let page = this.#pages.get(pageId);
      if (!page || !loaded.has(pageId)) {
        page = { shard, items: [] };
        this.#pages.set(pageId, page);
        loaded.add(pageId);
      }
      page.items.push({ uuid: entry.u.toLowerCase(), ordinal: entry.o as number, hash: entry.h, vector });
    }
    return [...loaded].map((pageId) => this.#meta(pageId));
  }

  /** Replaces a page's fragments. A null vector reuses the page's previous vector with that hash. */
  setPage(pageId: number, shard: number, items: readonly RagStoreItem[]): void {
    const previous = new Map((this.#pages.get(pageId)?.items ?? []).map((item) => [item.hash, item.vector]));
    const next = items.map((item) => {
      const vector = item.vector ?? previous.get(item.hash);
      if (!vector) throw new Error('Native RAG store has no earlier vector to reuse for this fragment.');
      return { uuid: item.uuid, ordinal: item.ordinal, hash: item.hash, vector };
    });
    if (next.length === 0) this.#pages.delete(pageId);
    else this.#pages.set(pageId, { shard, items: next });
  }

  removePage(pageId: number): void {
    this.#pages.delete(pageId);
  }

  /** The stored form of one shard, or null when no page uses it any more. */
  serialize(shard: number, dims: number): string | null {
    const entries: StoredEntry[] = [];
    for (const [pageId, page] of this.#pages) {
      if (page.shard !== shard) continue;
      for (const item of page.items) entries.push({ u: item.uuid, p: pageId, o: item.ordinal, h: item.hash, v: encodeFloat16Base64(item.vector) });
    }
    return entries.length === 0 ? null : JSON.stringify({ version: STORE_VERSION, dims, entries });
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
  loadShard(shard: number, raw: string | undefined, dims: number, pageIds: readonly number[]): Promise<RagPageMeta[]>;
  setPage(pageId: number, shard: number, items: readonly RagStoreItem[]): Promise<void>;
  removePage(pageId: number): Promise<void>;
  serialize(shard: number, dims: number): Promise<string | null>;
  search(query: Float32Array, limit: number): Promise<RagVectorHit[]>;
  /** Frees this graph's vectors (when the active graph changes). */
  dispose(): Promise<void>;
}

/** The store in the calling thread: for tests and environments without workers. */
export function inProcessRagVectorStore(store = new RagVectorStore()): RagVectorStorePort {
  return {
    generation: 0,
    clear: async () => store.clear(),
    loadShard: async (shard, raw, dims, pageIds) => store.loadShard(shard, raw, dims, pageIds),
    setPage: async (pageId, shard, items) => store.setPage(pageId, shard, items),
    removePage: async (pageId) => store.removePage(pageId),
    serialize: async (shard, dims) => store.serialize(shard, dims),
    search: async (query, limit) => store.search(query, limit),
    dispose: async () => store.clear(),
  };
}

// ---------- worker protocol ----------

export type RagStoreRequest =
  | { id: number; store: string; op: 'clear' }
  | { id: number; store: string; op: 'load-shard'; shard: number; raw: string | undefined; dims: number; pageIds: number[] }
  | { id: number; store: string; op: 'set-page'; pageId: number; shard: number; items: RagStoreItem[] }
  | { id: number; store: string; op: 'remove-page'; pageId: number }
  | { id: number; store: string; op: 'serialize'; shard: number; dims: number }
  | { id: number; store: string; op: 'search'; query: Float32Array; limit: number }
  | { id: number; store: string; op: 'dispose' };
export type RagStoreReply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function validItems(value: unknown): value is RagStoreItem[] {
  return Array.isArray(value) && value.every((item) => {
    const entry = record(item);
    return entry !== null && typeof entry.uuid === 'string' && isCount(entry.ordinal) && typeof entry.hash === 'string' && (entry.vector === null || entry.vector instanceof Uint16Array);
  });
}

/**
 * Applies one request to the named graph store. The worker entry is only this
 * plus `postMessage`; tests call it directly. Requests come from the plugin's
 * own frame, but are still checked before use.
 */
export function handleRagStoreRequest(stores: Map<string, RagVectorStore>, request: unknown): RagStoreReply | null {
  const message = record(request);
  if (!message || !Number.isSafeInteger(message.id)) return null;
  const id = message.id as number;
  try {
    if (typeof message.store !== 'string' || message.store === '' || message.store.length > 300) throw new Error('Native RAG store request has no store name.');
    const name = message.store;
    const store = (): RagVectorStore => {
      let existing = stores.get(name);
      if (!existing) {
        existing = new RagVectorStore();
        stores.set(name, existing);
      }
      return existing;
    };
    switch (message.op) {
      case 'clear':
        store().clear();
        return { id, ok: true, value: null };
      case 'load-shard':
        if (!isCount(message.shard) || !isCount(message.dims) || !(message.raw === undefined || typeof message.raw === 'string') || !Array.isArray(message.pageIds) || !message.pageIds.every(isCount)) throw new Error('Invalid native RAG shard load.');
        return { id, ok: true, value: store().loadShard(message.shard, message.raw, message.dims, message.pageIds) };
      case 'set-page':
        if (!isCount(message.pageId) || !isCount(message.shard) || !validItems(message.items)) throw new Error('Invalid native RAG page update.');
        store().setPage(message.pageId, message.shard, message.items);
        return { id, ok: true, value: null };
      case 'remove-page':
        if (!isCount(message.pageId)) throw new Error('Invalid native RAG page removal.');
        store().removePage(message.pageId);
        return { id, ok: true, value: null };
      case 'serialize':
        if (!isCount(message.shard) || !isCount(message.dims)) throw new Error('Invalid native RAG shard request.');
        return { id, ok: true, value: store().serialize(message.shard, message.dims) };
      case 'search':
        if (!(message.query instanceof Float32Array) || !isCount(message.limit)) throw new Error('Invalid native RAG search.');
        return { id, ok: true, value: store().search(message.query, message.limit) };
      case 'dispose':
        stores.delete(name);
        return { id, ok: true, value: null };
      default:
        throw new Error('Unknown native RAG store request.');
    }
  } catch (error) {
    return { id, ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
