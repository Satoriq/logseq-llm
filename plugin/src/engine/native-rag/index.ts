import { isPage } from '../../../../core/src/graph/graph-entities.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import { Policy } from '../../../../core/src/policy/privacy-policy.ts';
import type { Locality } from '../../../../core/src/policy/privacy-policy.ts';
import { compileBannedTerms, matchedTerms } from '../../../../core/src/policy/banned-words.ts';
import { RAG_CHUNK_FORMAT_VERSION, RagChunker } from '../../../../core/src/rag/rag-chunker.ts';
import type { RagChunk } from '../../../../core/src/rag/rag-chunker.ts';
import { StreamingSha256 } from '../gpu/artifact-integrity.ts';
import { createWebExclusiveLock, pluginEngineGraphStorageScope, ScopedFileStorage } from '../storage/index.ts';
import type { FileStorageLike, WebLocksNavigatorLike } from '../storage/index.ts';
import type { SdkGraphPort } from '../sdk-graph/index.ts';
import { toFloat16 } from './vector-codec.ts';
import { inProcessRagVectorStore } from './vector-store.ts';
import type { RagVectorStorePort } from './vector-store.ts';

/**
 * Native RAG index, store v2.
 *
 * - Vectors only: shards hold block UUID, page id, fragment ordinal, a chunk
 *   hash and a float16 vector. No note text is stored; v1's plaintext index is
 *   deleted on the first v2 build.
 * - Resumable: a build checkpoints its shards and manifest as it goes, so an
 *   interrupted build continues with the pages it had not finished.
 * - Incremental: a page is re-chunked from the live graph and only fragments
 *   whose hash changed are embedded again; DB edits refresh just their pages.
 * - Privacy at retrieval: every hit is re-read from the live graph and
 *   re-rendered for the requesting model's locality, and banned words are
 *   checked again, so a stale vector can never surface hidden or deleted text.
 * - Hybrid: exact text matches from the DB are fused with vector hits.
 */

/** v1 kept every indexed chunk's text in one value; it is removed on the first v2 build. */
export const NATIVE_RAG_LEGACY_INDEX_KEY = 'rag/qwen3-embedding-0.6b.json';
export const NATIVE_RAG_MANIFEST_KEY = 'rag/v2/manifest.json';
export const NATIVE_RAG_LOCK = 'rag-index';
export const NATIVE_RAG_QUERY_INSTRUCTION = 'Given a question, retrieve relevant passages from the Logseq graph.';
const MODEL = 'Qwen3-Embedding-0.6B';
const STORE_VERSION = 2;
// Qwen's WebGPU session is intentionally fed a small batch. A direct embedder
// receives two texts at a time; the production worker accepts a larger logical
// job and keeps its own physical GPU batches at two.
const EMBEDDING_BATCH_SIZE = 2;
const MAX_EMBEDDING_JOB_SIZE = 32;
const SHARD_TARGET_ENTRIES = 1_000;
const CHECKPOINT_EVERY_EMBEDDED = 256;
const CHECKPOINT_EVERY_MS = 30_000;
const GRAPH_CHECK_EVERY_PAGES = 50;
const VECTOR_CANDIDATES = 24;
const EXACT_TERMS = 2;
const EXACT_CANDIDATES = 30;
const FUSED_CANDIDATES = 12;
const MAX_RESULTS = 6;
/** Reciprocal-rank fusion constant (the usual 60). */
const RRF_K = 60;
const STORED_HASH_CHARS = 24;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const EXACT_STOPWORDS = new Set([
  'about', 'after', 'again', 'also', 'because', 'before', 'between', 'block', 'blocks', 'could', 'does', 'from', 'have', 'into', 'just', 'logseq',
  'more', 'note', 'notes', 'page', 'pages', 'please', 'should', 'some', 'tell', 'than', 'that', 'their', 'them', 'then', 'there', 'these', 'they',
  'this', 'those', 'what', 'when', 'where', 'which', 'while', 'with', 'would', 'your', 'about', 'find', 'show', 'search', 'list', 'summarize',
]);

/** A page as the indexer tracks it; its vectors live in the vector store. */
type PageState = { shard: number; uuids: string[]; hashes: string[] };
type PageRecord = { shard: number; policy: number; count: number };
type Manifest = {
  version: typeof STORE_VERSION;
  model: string;
  chunkFormat: string;
  dims: number;
  complete: boolean;
  /** When the pass that last completed started; edits after it are picked up by the next build. */
  checkpoint: number;
  /** When the current (possibly interrupted) pass started. */
  passStartedAt: number | null;
  shards: number[];
  pages: Record<string, PageRecord>;
  updatedAt: number;
};

export type NativeRagResult = { uuid: string; ordinal: number; label: string; text: string; score: number };
export type NativeRagContext = {
  text: string;
  sources: readonly { uuid: string; label: string }[];
  /** Most relevant first, so a prompt-size fit can drop the least relevant passage first. */
  passages: readonly { uuid: string; label: string; text: string }[];
};
export type NativeRagBuildProgress =
  | { phase: 'indexing'; pages: number; totalPages: number; embedded: number; reused: number; chunks: number }
  | { phase: 'saving'; pages: number; totalPages: number };
export type NativeRagOptions = {
  graphName: string;
  graph: SdkGraphPort;
  policy: Policy;
  storage: FileStorageLike;
  embed: (texts: readonly string[]) => Promise<number[][]>;
  /**
   * A logical request size for an embedder that re-batches internally. Direct
   * embedders retain the safe two-text default above.
   */
  embedJobSize?: number;
  ensureGraph: () => Promise<void>;
  /** The saved privacy snapshot's version: a change re-chunks pages (reusing unchanged vectors). */
  policyUpdatedAt: number;
  bannedWords: () => Promise<readonly string[]>;
  /** UI-only progress; no graph text leaves this indexer through this callback. */
  onProgress?: (progress: NativeRagBuildProgress) => void;
  locks?: WebLocksNavigatorLike;
  now?: () => number;
  /**
   * Where vectors are parsed, kept and scored. The plugin passes its vector
   * worker, so a question never blocks Logseq; the default runs in-process.
   */
  vectors?: RagVectorStorePort;
};

const textEncoder = new TextEncoder();

function sha256Hex(text: string): string {
  return new StreamingSha256().update(textEncoder.encode(text)).digestHex();
}

function storedHash(chunk: RagChunk): string {
  return chunk.sourceHash.slice(0, STORED_HASH_CHARS);
}

function shardKey(id: number): string {
  return `rag/v2/shard-${String(id).padStart(4, '0')}.json`;
}

function isResultLimit(error: unknown): boolean {
  return error instanceof Error && (error as Error & { code?: unknown }).code === 'result-limit';
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function parseManifest(raw: string): Manifest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const value = record(parsed);
  const pages = record(value?.pages);
  if (!value || !pages || value.version !== STORE_VERSION || typeof value.model !== 'string' || typeof value.chunkFormat !== 'string') return null;
  if (!Number.isSafeInteger(value.dims) || (value.dims as number) < 0 || typeof value.complete !== 'boolean' || !Number.isSafeInteger(value.checkpoint)) return null;
  if (!Array.isArray(value.shards) || !value.shards.every((id) => Number.isSafeInteger(id) && id >= 0)) return null;
  const cleanPages: Record<string, PageRecord> = {};
  for (const [key, entry] of Object.entries(pages)) {
    const page = record(entry);
    if (!/^[1-9][0-9]{0,15}$/u.test(key) || !page || !Number.isSafeInteger(page.shard) || !Number.isFinite(page.policy) || !Number.isSafeInteger(page.count)) return null;
    cleanPages[key] = { shard: page.shard as number, policy: page.policy as number, count: page.count as number };
  }
  return {
    version: STORE_VERSION,
    model: value.model,
    chunkFormat: value.chunkFormat,
    dims: value.dims as number,
    complete: value.complete,
    checkpoint: value.checkpoint as number,
    passStartedAt: Number.isSafeInteger(value.passStartedAt) ? (value.passStartedAt as number) : null,
    shards: [...new Set(value.shards as number[])],
    pages: cleanPages,
    updatedAt: Number.isSafeInteger(value.updatedAt) ? (value.updatedAt as number) : 0,
  };
}

/** Distinctive words (and quoted phrases) worth an exact DB lookup, longest first. */
function exactTerms(query: string): string[] {
  const quoted = [...query.matchAll(/"([^"\n]{3,80})"/gu)].map((match) => match[1]!.trim().toLowerCase());
  const words = (query.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]{3,}/gu) ?? []).filter((word) => !EXACT_STOPWORDS.has(word));
  return [...new Set([...quoted, ...words.sort((first, second) => second.length - first.length)])].slice(0, EXACT_TERMS);
}

/** Durable, graph-scoped Qwen embedding index. It only embeds text allowed to a local model. */
export class NativeRag {
  readonly #options: NativeRagOptions;
  readonly #embedJobSize: number;
  readonly #localChunker: RagChunker;
  readonly #cloudChunker: RagChunker;
  readonly #vectors: RagVectorStorePort;
  #storage: ScopedFileStorage | null = null;
  #loadedGeneration = -1;
  #manifestLoaded = false;
  #shardsLoaded = false;
  #manifest: Manifest | null = null;
  #pages = new Map<number, PageState>();
  #shardSizes = new Map<number, number>();
  #dirtyShards = new Set<number>();
  #queue: Promise<void> = Promise.resolve();
  #building: Promise<void> | null = null;

  constructor(options: NativeRagOptions) {
    if (!options || typeof options.embed !== 'function' || typeof options.ensureGraph !== 'function') throw new Error('Native RAG requires graph, policy, embedding, and graph guard ports.');
    this.#options = options;
    const requestedJobSize = options.embedJobSize ?? EMBEDDING_BATCH_SIZE;
    if (!Number.isSafeInteger(requestedJobSize) || requestedJobSize < 1 || requestedJobSize > MAX_EMBEDDING_JOB_SIZE) throw new Error(`Native RAG embedding job size must be between 1 and ${MAX_EMBEDDING_JOB_SIZE}.`);
    this.#embedJobSize = requestedJobSize;
    this.#vectors = options.vectors ?? inProcessRagVectorStore();
    const deps = { reader: options.graph as unknown as GraphPort<GNode, PropertyInfo>, policy: options.policy, ensureGraph: options.ensureGraph, propertyMode: 'names' as const };
    this.#localChunker = new RagChunker(deps, { hash: sha256Hex, locality: 'local' });
    this.#cloudChunker = new RagChunker(deps, { hash: sha256Hex, locality: 'cloud' });
  }

  /** Resumes an interrupted build, or refreshes what changed since the last complete one. */
  async rebuild(options: { fromScratch?: boolean } = {}): Promise<void> {
    if (options.fromScratch) await this.reset();
    if (!this.#building) this.#building = this.#serial(() => this.#build()).finally(() => { this.#building = null; });
    return this.#building;
  }

  /** Re-indexes just the pages of these changed blocks (from DB change events). */
  async refresh(blockUuids: readonly string[]): Promise<void> {
    return this.#serial(() => this.#refresh(blockUuids));
  }

  /** Removes every stored index value for this graph (v1 and v2). */
  async reset(): Promise<void> {
    return this.#serial(async () => {
      const storage = await this.#storageFor();
      await this.#removeStoredIndex(storage);
      await this.#vectors.clear();
      this.#manifest = null;
      this.#manifestLoaded = true;
      this.#shardsLoaded = true;
      this.#loadedGeneration = this.#vectors.generation;
      this.#pages.clear();
      this.#shardSizes.clear();
      this.#dirtyShards.clear();
    });
  }

  /** Frees this index's vectors once any running build or refresh has finished. */
  async dispose(): Promise<void> {
    return this.#serial(() => this.#vectors.dispose());
  }

  /** Lets DB-change listeners refresh only an index the user explicitly built. */
  async hasIndex(): Promise<boolean> {
    await this.#ensureManifest();
    return this.#manifest !== null;
  }

  async search(query: string, limit = MAX_RESULTS, locality: Locality = 'local'): Promise<NativeRagResult[]> {
    if (query.trim() === '') return [];
    await this.#options.ensureGraph();
    // A chat must never turn its first short question into a whole-graph
    // indexing job. Explicit RAG setup builds; ordinary chat only uses an
    // index that already exists.
    await this.#ensureManifest();
    if (!this.#manifest) return [];
    await this.#ensureShards();
    if (this.#pages.size === 0) return [];
    const [rawQuery] = await this.#options.embed([`Instruct: ${NATIVE_RAG_QUERY_INSTRUCTION}\nQuery: ${query.trim()}`]);
    if (!rawQuery) throw new Error('Native RAG embedding returned no query vector.');
    // Scoring every vector is the heavy step; the vector store (a worker in
    // the plugin) does it and returns each block's best fragment.
    const vectorRanked = (await this.#vectors.search(Float32Array.from(rawQuery), VECTOR_CANDIDATES)).map((hit) => [hit.uuid, { score: hit.score, ordinal: hit.ordinal }] as const);
    const exactRanked = await this.#exactMatches(query);
    const fused = new Map<string, { score: number; ordinal: number }>();
    vectorRanked.forEach(([uuid, hit], rank) => fused.set(uuid, { score: 1 / (RRF_K + rank + 1), ordinal: hit.ordinal }));
    exactRanked.forEach((uuid, rank) => {
      const previous = fused.get(uuid);
      fused.set(uuid, { score: (previous?.score ?? 0) + 1 / (RRF_K + rank + 1), ordinal: previous?.ordinal ?? 0 });
    });
    const candidates = [...fused.entries()].sort((first, second) => second[1].score - first[1].score).slice(0, FUSED_CANDIDATES);
    if (candidates.length === 0) return [];
    // Live re-read under the requesting model's privacy view: a vector is only
    // a pointer, never permission to show text.
    const nodes = await this.#options.graph.byUuids(candidates.map(([uuid]) => uuid));
    const chunker = locality === 'cloud' ? this.#cloudChunker : this.#localChunker;
    const groups = await chunker.sourceGroups(nodes, new Map(candidates.map(([uuid, hit]) => [uuid, hit.ordinal])));
    const banned = compileBannedTerms(await this.#options.bannedWords());
    const scores = new Map(candidates.map(([uuid, hit]) => [uuid, hit.score]));
    return groups
      .map((group) => group[0])
      .filter((chunk): chunk is RagChunk => chunk !== undefined && matchedTerms(chunk.text, banned).length === 0)
      .slice(0, Math.min(Math.max(1, limit), MAX_RESULTS))
      .map((chunk) => ({ uuid: chunk.sourceUuid, ordinal: chunk.ordinal, label: chunk.source.label, text: chunk.text, score: scores.get(chunk.sourceUuid) ?? 0 }));
  }

  /**
   * Block references only, for a Bridge chat: the bridge re-reads and
   * re-renders them through its own privacy view. Hits not visible to the
   * requesting model's locality are already left out here.
   */
  async searchRefs(query: string, locality: Locality): Promise<{ uuid: string; ordinal: number }[]> {
    return (await this.search(query, MAX_RESULTS, locality)).map((result) => ({ uuid: result.uuid, ordinal: result.ordinal }));
  }

  async context(query: string): Promise<NativeRagContext> {
    const matches = await this.search(query);
    if (matches.length === 0) return { text: '', sources: [], passages: [] };
    return {
      text: `Retrieved Logseq context (answer from this only when relevant):\n${matches.map((match) => `[${match.label}]\n${match.text}`).join('\n\n')}`,
      sources: matches.map((match) => ({ uuid: match.uuid, label: match.label })),
      passages: matches.map((match) => ({ uuid: match.uuid, label: match.label, text: match.text })),
    };
  }

  #serial<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(() => createWebExclusiveLock(this.#options.locks).runExclusive(NATIVE_RAG_LOCK, task));
    this.#queue = run.then(() => undefined, () => undefined);
    return run;
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }

  async #storageFor(): Promise<ScopedFileStorage> {
    if (!this.#storage) this.#storage = new ScopedFileStorage(this.#options.storage, await pluginEngineGraphStorageScope(this.#options.graphName));
    return this.#storage;
  }

  async #ensureManifest(): Promise<void> {
    if (this.#manifestLoaded) return;
    const raw = await (await this.#storageFor()).getItem(NATIVE_RAG_MANIFEST_KEY);
    const manifest = raw === undefined ? null : parseManifest(raw);
    // An index from another model or chunk format is treated as absent; the
    // next build replaces it.
    this.#manifest = manifest && manifest.model === MODEL && manifest.chunkFormat === RAG_CHUNK_FORMAT_VERSION ? manifest : null;
    this.#manifestLoaded = true;
  }

  async #ensureShards(): Promise<void> {
    await this.#ensureManifest();
    // A restarted vector worker has lost its vectors: load them again.
    if (this.#shardsLoaded && this.#loadedGeneration === this.#vectors.generation) return;
    const generation = this.#vectors.generation;
    this.#pages.clear();
    this.#shardSizes.clear();
    await this.#vectors.clear();
    const manifest = this.#manifest;
    if (manifest) {
      const storage = await this.#storageFor();
      const pagesByShard = new Map<number, number[]>();
      for (const [key, page] of Object.entries(manifest.pages)) {
        if (page.count <= 0) continue;
        const pageIds = pagesByShard.get(page.shard) ?? [];
        pageIds.push(Number(key));
        pagesByShard.set(page.shard, pageIds);
      }
      for (const shard of manifest.shards) {
        const pageIds = pagesByShard.get(shard);
        if (!pageIds) continue;
        // This frame only reads the stored text; the vector store parses and decodes it.
        const loaded = await this.#vectors.loadShard(shard, await storage.getItem(shardKey(shard)), manifest.dims, pageIds);
        for (const page of loaded) this.#pages.set(page.pageId, { shard, uuids: page.uuids, hashes: page.hashes });
      }
      // A page whose vectors did not load (a damaged or missing shard) is
      // simply indexed again by the next build.
      for (const [key, page] of Object.entries(manifest.pages)) {
        const loaded = this.#pages.get(Number(key));
        if (page.count > 0 && (!loaded || loaded.uuids.length !== page.count)) {
          delete manifest.pages[key];
          if (loaded) {
            this.#pages.delete(Number(key));
            await this.#vectors.removePage(Number(key));
          }
          manifest.complete = false;
        }
      }
      for (const page of this.#pages.values()) this.#shardSizes.set(page.shard, (this.#shardSizes.get(page.shard) ?? 0) + page.uuids.length);
    }
    this.#shardsLoaded = true;
    this.#loadedGeneration = generation;
  }

  async #removeStoredIndex(storage: ScopedFileStorage): Promise<void> {
    const keys = await storage.allKeys();
    for (const key of keys) {
      if (key === NATIVE_RAG_LEGACY_INDEX_KEY || key === NATIVE_RAG_MANIFEST_KEY || key.startsWith('rag/v2/')) await storage.removeItem(key);
    }
  }

  async #build(): Promise<void> {
    await this.#options.ensureGraph();
    await this.#ensureShards();
    const storage = await this.#storageFor();
    if (!this.#manifest) {
      await this.#removeStoredIndex(storage);
      this.#pages.clear();
      this.#shardSizes.clear();
      await this.#vectors.clear();
      this.#manifest = { version: STORE_VERSION, model: MODEL, chunkFormat: RAG_CHUNK_FORMAT_VERSION, dims: 0, complete: false, checkpoint: 0, passStartedAt: null, shards: [], pages: {}, updatedAt: this.#now() };
    } else if (await storage.getItem(NATIVE_RAG_LEGACY_INDEX_KEY).catch(() => undefined) !== undefined) {
      // v1 stored every chunk's text; v2 never needs it.
      await storage.removeItem(NATIVE_RAG_LEGACY_INDEX_KEY);
    }
    const manifest = this.#manifest;
    manifest.passStartedAt ??= this.#now();
    const pageIds = await this.#options.graph.indexPageIdsComplete();
    const current = new Set(pageIds);
    for (const pageId of [...this.#pages.keys()]) if (!current.has(pageId)) await this.#removePage(pageId);
    for (const key of Object.keys(manifest.pages)) if (!current.has(Number(key))) delete manifest.pages[key];
    const policy = this.#options.policyUpdatedAt;
    const unfinished = pageIds.filter((pageId) => manifest.pages[String(pageId)]?.policy !== policy);
    let todo = unfinished;
    if (manifest.complete && unfinished.length === 0) {
      let changed: number[];
      try {
        changed = await this.#options.graph.indexChangedPageIds(manifest.checkpoint);
      } catch (error) {
        if (!isResultLimit(error)) throw error;
        // Too many changes to list: re-chunk every page; unchanged fragments keep their vectors.
        changed = pageIds;
      }
      todo = [...new Set(changed)].filter((pageId) => current.has(pageId));
    }
    manifest.complete = false;
    await this.#indexPages(todo);
    manifest.complete = true;
    manifest.checkpoint = manifest.passStartedAt ?? this.#now();
    manifest.passStartedAt = null;
    this.#options.onProgress?.({ phase: 'saving', pages: todo.length, totalPages: todo.length });
    await this.#flush();
  }

  async #refresh(blockUuids: readonly string[]): Promise<void> {
    await this.#ensureShards();
    if (!this.#manifest) return;
    await this.#options.ensureGraph();
    const changed = new Set(blockUuids.filter((uuid) => typeof uuid === 'string' && UUID.test(uuid)).map((uuid) => uuid.toLowerCase()));
    if (changed.size === 0) return;
    const pageIds = new Set<number>();
    for (const [pageId, page] of this.#pages) if (page.uuids.some((uuid) => changed.has(uuid))) pageIds.add(pageId);
    for (const node of await this.#options.graph.byUuids([...changed])) {
      if (isPage(node)) pageIds.add(node.id);
      else if (node.pageId !== null) pageIds.add(node.pageId);
    }
    if (pageIds.size === 0) return;
    await this.#indexPages([...pageIds]);
    await this.#flush();
  }

  /**
   * Re-chunks each page from the live graph (local view, banned words left
   * out) and embeds only fragments whose hash is new. GPU jobs span pages, and
   * the store is checkpointed regularly so an interruption loses little.
   */
  async #indexPages(pageIds: readonly number[]): Promise<void> {
    const manifest = this.#manifest!;
    const bannedTerms = compileBannedTerms(await this.#options.bannedWords());
    const policy = this.#options.policyUpdatedAt;
    // A null vector is either still being embedded or (when the page already
    // has a fragment with that hash) reused by the store.
    type Pending = { pageId: number; chunks: RagChunk[]; vectors: (Uint16Array | null)[]; missing: number };
    const pending: Pending[] = [];
    const queue: { page: Pending; index: number }[] = [];
    let pagesDone = 0;
    let embedded = 0;
    let reused = 0;
    let chunkCount = 0;
    let sinceCheckpoint = 0;
    let lastCheckpoint = this.#now();
    const report = (): void => this.#options.onProgress?.({ phase: 'indexing', pages: pagesDone, totalPages: pageIds.length, embedded, reused, chunks: chunkCount });
    const finalizeReady = async (): Promise<void> => {
      for (let index = 0; index < pending.length;) {
        const page = pending[index]!;
        if (page.missing > 0) {
          index += 1;
          continue;
        }
        pending.splice(index, 1);
        await this.#setPage(page.pageId, page.chunks, page.vectors, policy);
        pagesDone += 1;
      }
    };
    const runJob = async (count: number): Promise<void> => {
      const job = queue.splice(0, count);
      const vectors = await this.#options.embed(job.map(({ page, index }) => page.chunks[index]!.text));
      if (vectors.length !== job.length) throw new Error('Native RAG embedding returned an unexpected batch size.');
      job.forEach(({ page, index }, position) => {
        const vector = toFloat16(vectors[position]!);
        if (manifest.dims === 0) manifest.dims = vector.length;
        if (vector.length !== manifest.dims) throw new Error('Native RAG embedding returned an unexpected vector size.');
        page.vectors[index] = vector;
        page.missing -= 1;
      });
      embedded += job.length;
      sinceCheckpoint += job.length;
    };
    for (const [position, pageId] of pageIds.entries()) {
      if (position > 0 && position % GRAPH_CHECK_EVERY_PAGES === 0) await this.#options.ensureGraph();
      const blocks = await this.#options.graph.pageBlocksWithChainsComplete(pageId);
      const chunks = (await this.#localChunker.chunks(blocks)).filter((chunk) => matchedTerms(chunk.text, bannedTerms).length === 0);
      const previous = new Set(this.#pages.get(pageId)?.hashes ?? []);
      const page: Pending = { pageId, chunks, vectors: chunks.map(() => null), missing: 0 };
      chunks.forEach((chunk, index) => {
        if (previous.has(storedHash(chunk))) {
          reused += 1;
        } else {
          page.missing += 1;
          queue.push({ page, index });
        }
      });
      chunkCount += chunks.length;
      pending.push(page);
      while (queue.length >= this.#embedJobSize) await runJob(this.#embedJobSize);
      await finalizeReady();
      report();
      if (sinceCheckpoint >= CHECKPOINT_EVERY_EMBEDDED || (sinceCheckpoint > 0 && this.#now() - lastCheckpoint >= CHECKPOINT_EVERY_MS)) {
        await this.#flush();
        sinceCheckpoint = 0;
        lastCheckpoint = this.#now();
      }
    }
    while (queue.length > 0) await runJob(Math.min(queue.length, this.#embedJobSize));
    await finalizeReady();
    report();
  }

  async #setPage(pageId: number, chunks: readonly RagChunk[], vectors: readonly (Uint16Array | null)[], policy: number): Promise<void> {
    const manifest = this.#manifest!;
    const previous = this.#pages.get(pageId);
    if (previous) {
      this.#shardSizes.set(previous.shard, (this.#shardSizes.get(previous.shard) ?? 0) - previous.uuids.length);
      this.#dirtyShards.add(previous.shard);
    }
    if (chunks.length === 0) {
      this.#pages.delete(pageId);
      if (previous) await this.#vectors.removePage(pageId);
      manifest.pages[String(pageId)] = { shard: -1, policy, count: 0 };
      return;
    }
    const shard = previous ? previous.shard : this.#openShard();
    const items = chunks.map((chunk, index) => ({ uuid: chunk.sourceUuid, ordinal: chunk.ordinal, hash: storedHash(chunk), vector: vectors[index] ?? null }));
    const page = { shard, uuids: items.map((item) => item.uuid), hashes: items.map((item) => item.hash) };
    await this.#vectors.setPage(pageId, shard, items);
    this.#pages.set(pageId, page);
    this.#shardSizes.set(shard, (this.#shardSizes.get(shard) ?? 0) + items.length);
    this.#dirtyShards.add(shard);
    if (!manifest.shards.includes(shard)) manifest.shards.push(shard);
    manifest.pages[String(pageId)] = { shard, policy, count: items.length };
  }

  async #removePage(pageId: number): Promise<void> {
    const page = this.#pages.get(pageId);
    if (!page) return;
    this.#shardSizes.set(page.shard, (this.#shardSizes.get(page.shard) ?? 0) - page.uuids.length);
    this.#dirtyShards.add(page.shard);
    this.#pages.delete(pageId);
    await this.#vectors.removePage(pageId);
  }

  #openShard(): number {
    const manifest = this.#manifest!;
    const last = manifest.shards.at(-1);
    if (last !== undefined && (this.#shardSizes.get(last) ?? 0) < SHARD_TARGET_ENTRIES) return last;
    return manifest.shards.length === 0 ? 0 : Math.max(...manifest.shards) + 1;
  }

  /** Shards first, then the manifest, so a manifest never points at vectors that were not written. */
  async #flush(): Promise<void> {
    const manifest = this.#manifest;
    if (!manifest) return;
    const storage = await this.#storageFor();
    for (const shard of [...this.#dirtyShards].sort((first, second) => first - second)) {
      // The vector store encodes the shard; this frame only writes the text.
      const raw = await this.#vectors.serialize(shard, manifest.dims);
      if (raw === null) {
        await storage.removeItem(shardKey(shard));
        manifest.shards = manifest.shards.filter((id) => id !== shard);
      } else {
        await storage.setItem(shardKey(shard), raw);
      }
    }
    this.#dirtyShards.clear();
    manifest.updatedAt = this.#now();
    await storage.setItem(NATIVE_RAG_MANIFEST_KEY, JSON.stringify(manifest));
  }

  /** Block UUIDs whose text contains the query's most distinctive words, most matches first. */
  async #exactMatches(query: string): Promise<string[]> {
    const terms = exactTerms(query);
    if (terms.length === 0) return [];
    // Exact matching is an extra signal: a term too common for one bounded
    // query (or any lookup failure) just contributes nothing.
    const results = await Promise.all(terms.map((term) => this.#options.graph.searchBlocks(term).catch(() => [] as number[])));
    const counts = new Map<number, number>();
    for (const ids of results) for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
    const ranked = [...counts.entries()].sort((first, second) => second[1] - first[1]).slice(0, EXACT_CANDIDATES).map(([id]) => id);
    if (ranked.length === 0) return [];
    const nodes = await this.#options.graph.byIds(ranked);
    return nodes.filter((node) => node.uuid !== null && !isPage(node)).map((node) => node.uuid!.toLowerCase());
  }
}
