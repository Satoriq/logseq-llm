import { isUuid } from '../../../../core/src/shared/guards.ts';
import { isPage } from '../../../../core/src/graph/graph-entities.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import type { Policy } from '../../../../core/src/policy/privacy-policy.ts';
import type { Locality } from '../../../../core/src/policy/privacy-policy.ts';
import { compileBannedTerms, matchedTerms } from '../../../../core/src/policy/banned-words.ts';
import { RagChunker } from '../../../../core/src/rag/rag-chunker.ts';
import type { RagChunk } from '../../../../core/src/rag/rag-chunker.ts';
import { StreamingSha256 } from '../gpu/artifact-integrity.ts';
import { createWebExclusiveLock } from '../storage/index.ts';
import type { FileStorageLike, WebLocksNavigatorLike } from '../storage/index.ts';
import type { SdkGraphPort } from '../sdk-graph/index.ts';
import { NO_NOTES_FOUND, RAG_MIN_SCORE } from './native-rag-constants.ts';
import type { RagSearchPurpose } from './native-rag-constants.ts';
import { IndexingPass, type IndexingPassOptions } from './indexing-pass.ts';
import { StoredIndex } from './stored-index.ts';
import { inProcessRagVectorStore } from './vector-store.ts';
import type { RagVectorStorePort } from './vector-store.ts';
import type { Manifest } from './rag-manifest.ts';
import { exactTerms, relatedHits } from './hit-ranking.ts';
import type { FusedHit } from './hit-ranking.ts';

export { NATIVE_RAG_LEGACY_INDEX_KEY, NATIVE_RAG_MANIFEST_KEY } from './rag-manifest.ts';

export const NATIVE_RAG_LOCK = 'rag-index';

export const NATIVE_RAG_QUERY_INSTRUCTION = 'Given a question, retrieve relevant passages from the Logseq graph.';

// Qwen's WebGPU session is intentionally fed a small batch. A direct embedder
// receives two texts at a time; the production worker accepts a larger logical
// job and keeps its own physical GPU batches at two.
const EMBEDDING_BATCH_SIZE = 2;

const MAX_EMBEDDING_JOB_SIZE = 32;

const GRAPH_CHECK_EVERY_PAGES = 50;

/** Vector hits scored per question, so exact matches can find their block's score among them. */
const SCORED_CANDIDATES = 200;

const EXACT_CANDIDATES = 30;

const MAX_RESULTS = 6;

/** How many notes, for which model's privacy view, and why (which minimum score applies). */
export type NativeRagSearchOptions = { limit?: number; locality?: Locality; purpose?: RagSearchPurpose };

export type NativeRagResult = { uuid: string; ordinal: number; label: string; text: string; score: number };

export type NativeRagContext = {
  text: string;
  sources: readonly { uuid: string; label: string }[];
  /** Most relevant first, so a prompt-size fit can drop the least relevant passage first. */
  passages: readonly { uuid: string; label: string; text: string }[];
};

export type NativeRagBuildProgress =
  | {
      phase: 'indexing';
      scanned: number;
      pages: number;
      totalPages: number;
      embedded: number;
      reused: number;
      chunks: number;
    }
  | { phase: 'saving'; pages: number; totalPages: number };

export type NativeRagOptions = {
  graphName: string;
  graph: SdkGraphPort;
  policy: Policy;
  storage: FileStorageLike;
  embed: IndexingPassOptions['embed'];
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

function isResultLimit(error: unknown): boolean {
  return error instanceof Error && (error as Error & { code?: unknown }).code === 'result-limit';
}

/**
 * Durable, graph-scoped Qwen embedding index. It only embeds text allowed to a local model.
 *
 * - Vectors only: shards hold block UUID, page id, fragment ordinal, a chunk
 *   hash and a float16 vector. No note text is stored; v1's plaintext index is
 *   deleted on the first build, like a v2 index.
 * - Resumable: a build checkpoints its shards and manifest as it goes, so an
 *   interrupted build continues with the pages it had not finished.
 * - Incremental: a page is re-chunked from the live graph and only fragments
 *   whose hash changed are embedded again; DB edits refresh just their pages.
 * - Privacy at retrieval: every hit is re-read from the live graph and
 *   re-rendered for the requesting model's locality, and banned words are
 *   checked again, so a stale vector can never surface hidden or deleted text.
 * - Hybrid: exact text matches from the DB are fused with vector hits.
 */
export class NativeRag {
  readonly #options: NativeRagOptions;
  readonly #embedJobSize: number;
  readonly #localChunker: RagChunker;
  readonly #cloudChunker: RagChunker;
  readonly #vectors: RagVectorStorePort;

  readonly #index: StoredIndex;
  #queue: Promise<void> = Promise.resolve();
  #building: Promise<void> | null = null;

  constructor(options: NativeRagOptions) {
    if (!options || typeof options.embed !== 'function' || typeof options.ensureGraph !== 'function') {
      throw new Error('Native RAG requires graph, policy, embedding, and graph guard ports.');
    }

    this.#options = options;
    const requestedJobSize = options.embedJobSize ?? EMBEDDING_BATCH_SIZE;

    if (!Number.isSafeInteger(requestedJobSize) || requestedJobSize < 1 || requestedJobSize > MAX_EMBEDDING_JOB_SIZE) {
      throw new Error(`Native RAG embedding job size must be between 1 and ${MAX_EMBEDDING_JOB_SIZE}.`);
    }

    this.#embedJobSize = requestedJobSize;
    this.#vectors = options.vectors ?? inProcessRagVectorStore();
    this.#index = new StoredIndex({
      graphName: options.graphName,
      storage: options.storage,
      vectors: this.#vectors,
      now: () => this.#now(),
    });
    const dependencies = {
      reader: options.graph as unknown as GraphPort<GNode, PropertyInfo>,
      policy: options.policy,
      ensureGraph: options.ensureGraph,
      propertyMode: 'names' as const,
    };
    this.#localChunker = new RagChunker(dependencies, { hash: sha256Hex, locality: 'local' });
    this.#cloudChunker = new RagChunker(dependencies, { hash: sha256Hex, locality: 'cloud' });
  }

  /** Resumes an interrupted build, or refreshes what changed since the last complete one. */
  async rebuild(options: { fromScratch?: boolean } = {}): Promise<void> {
    if (options.fromScratch) await this.reset();

    if (!this.#building) {
      this.#building = this.#runSerialized(() => this.#buildIndex()).finally(() => {
        this.#building = null;
      });
    }

    return this.#building;
  }

  /** Re-indexes just the pages of these changed blocks (from DB change events). */
  async refresh(blockUuids: readonly string[]): Promise<void> {
    return this.#runSerialized(() => this.#reindexChangedPages(blockUuids));
  }

  /** Removes every stored index value for this graph, of any store version. */
  async reset(): Promise<void> {
    return this.#runSerialized(() => this.#index.reset());
  }

  /** Frees this index's vectors once any running build or refresh has finished. */
  async dispose(): Promise<void> {
    return this.#runSerialized(() => this.#vectors.dispose());
  }

  /** Lets DB-change listeners refresh only an index the user explicitly built. */
  async hasIndex(): Promise<boolean> {
    await this.#index.ensureManifest();
    return this.#index.manifest !== null;
  }

  async search(query: string, options: NativeRagSearchOptions = {}): Promise<NativeRagResult[]> {
    const { limit = MAX_RESULTS, locality = 'local', purpose = 'automatic' } = options;
    if (query.trim() === '' || !(await this.#openForSearch())) return [];

    const [rawQuery] = await this.#options.embed([`Instruct: ${NATIVE_RAG_QUERY_INSTRUCTION}\nQuery: ${query.trim()}`]);
    if (!rawQuery) throw new Error('Native RAG embedding returned no query vector.');

    // Scoring every vector is the heavy step; the vector store (a worker in
    // the plugin) does it and returns each block's best fragment.
    const vectorHits = await this.#vectors.search(Float32Array.from(rawQuery), SCORED_CANDIDATES);
    const hits = relatedHits(vectorHits, await this.#exactMatches(query), RAG_MIN_SCORE[purpose]);
    if (hits.length === 0) return [];

    const chunks = await this.#liveChunks(hits, locality);
    const scores = new Map(hits.map((hit) => [hit.uuid, hit.score]));
    return chunks.slice(0, Math.min(Math.max(1, limit), MAX_RESULTS)).map((chunk) => ({
      uuid: chunk.sourceUuid,
      ordinal: chunk.ordinal,
      label: chunk.source.label,
      text: chunk.text,
      score: scores.get(chunk.sourceUuid) ?? 0,
    }));
  }

  /**
   * True when a built index with pages is loaded. A chat must never turn its
   * first short question into a whole-graph indexing job: explicit RAG setup
   * builds, and ordinary chat only uses an index that already exists.
   */
  async #openForSearch(): Promise<boolean> {
    await this.#options.ensureGraph();
    if (!(await this.hasIndex())) return false;

    await this.#index.ensureShards();
    return !this.#index.isEmpty;
  }

  /**
   * Live re-read under the requesting model's privacy view: a vector is only
   * a pointer, never permission to show text.
   */
  async #liveChunks(hits: readonly FusedHit[], locality: Locality): Promise<RagChunk[]> {
    const nodes = await this.#options.graph.byUuids(hits.map((hit) => hit.uuid));
    const chunker = locality === 'cloud' ? this.#cloudChunker : this.#localChunker;
    const groups = await chunker.sourceGroups(nodes, new Map(hits.map((hit) => [hit.uuid, hit.ordinal])));
    const banned = compileBannedTerms(await this.#options.bannedWords());
    return groups
      .map((group) => group[0])
      .filter((chunk): chunk is RagChunk => chunk !== undefined && matchedTerms(chunk.text, banned).length === 0);
  }

  /**
   * Block references only, for a Bridge chat: the bridge re-reads and
   * re-renders them through its own privacy view. Hits not visible to the
   * requesting model's locality are already left out here.
   */
  async searchRefs(
    query: string,
    { locality, purpose }: { locality: Locality; purpose: RagSearchPurpose },
  ): Promise<{ uuid: string; ordinal: number }[]> {
    return (await this.search(query, { locality, purpose })).map((result) => ({
      uuid: result.uuid,
      ordinal: result.ordinal,
    }));
  }

  async context(query: string): Promise<NativeRagContext> {
    const matches = await this.search(query);
    if (matches.length === 0) return NO_NOTES_FOUND;

    return {
      text: `Retrieved Logseq context (answer from this only when relevant):\n${matches.map((match) => `[${match.label}]\n${match.text}`).join('\n\n')}`,
      sources: matches.map((match) => ({ uuid: match.uuid, label: match.label })),
      passages: matches.map((match) => ({ uuid: match.uuid, label: match.label, text: match.text })),
    };
  }

  #runSerialized<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(() => createWebExclusiveLock(this.#options.locks).runExclusive(NATIVE_RAG_LOCK, task));
    this.#queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async #buildIndex(): Promise<void> {
    await this.#options.ensureGraph();
    const manifest = await this.#index.openForBuild();
    manifest.passStartedAt ??= this.#now();
    const pageIds = await this.#options.graph.indexPageIdsComplete();
    await this.#index.keepOnly(new Set(pageIds));
    const outdated = await this.#pagesToIndex(manifest, pageIds);
    manifest.complete = false;
    await this.#indexPages(outdated);
    manifest.complete = true;
    manifest.checkpoint = manifest.passStartedAt ?? this.#now();
    manifest.passStartedAt = null;
    this.#options.onProgress?.({ phase: 'saving', pages: outdated.length, totalPages: outdated.length });
    await this.#index.write();
  }

  /** Pages an interrupted pass or a privacy change left over; otherwise those edited since the last pass. */
  async #pagesToIndex(manifest: Manifest, pageIds: number[]): Promise<number[]> {
    const unfinished = pageIds.filter(
      (pageId) => manifest.pages[String(pageId)]?.policy !== this.#options.policyUpdatedAt,
    );
    if (!manifest.complete || unfinished.length > 0) return unfinished;

    const current = new Set(pageIds);

    try {
      const changed = await this.#options.graph.indexChangedPageIds(manifest.checkpoint);
      return [...new Set(changed)].filter((pageId) => current.has(pageId));
    } catch (error) {
      if (!isResultLimit(error)) throw error;

      // Too many changes to list: re-chunk every page; unchanged fragments keep their vectors.
      return [...current];
    }
  }

  async #reindexChangedPages(blockUuids: readonly string[]): Promise<void> {
    await this.#index.ensureShards();
    if (!this.#index.manifest) return;

    await this.#options.ensureGraph();
    const changed = new Set(
      blockUuids.filter((uuid) => typeof uuid === 'string' && isUuid(uuid)).map((uuid) => uuid.toLowerCase()),
    );
    if (changed.size === 0) return;

    const pageIds = new Set(this.#index.pagesWithAnyBlock(changed));

    for (const node of await this.#options.graph.byUuids([...changed])) {
      if (isPage(node)) pageIds.add(node.id);
      else if (node.pageId !== null) pageIds.add(node.pageId);
    }

    if (pageIds.size === 0) return;

    await this.#indexPages([...pageIds]);
    await this.#index.write();
  }

  /** Re-chunks each page from the live graph (local view, banned words left out) and indexes its fragments. */
  async #indexPages(pageIds: readonly number[]): Promise<void> {
    const bannedTerms = compileBannedTerms(await this.#options.bannedWords());
    let scanned = 0;

    const report = (inFlight = 0): void => {
      const progress = pass.progress;
      this.#options.onProgress?.({
        phase: 'indexing',
        totalPages: pageIds.length,
        scanned,
        ...progress,
        embedded: progress.embedded + inFlight,
      });
    };

    const pass = new IndexingPass({
      report,
      index: this.#index,
      embed: this.#options.embed,
      embedJobSize: this.#embedJobSize,
      policy: this.#options.policyUpdatedAt,
      now: () => this.#now(),
    });
    report();

    for (const [position, pageId] of pageIds.entries()) {
      if (position > 0 && position % GRAPH_CHECK_EVERY_PAGES === 0) await this.#options.ensureGraph();

      const blocks = await this.#options.graph.pageBlocksWithChainsComplete(pageId);
      const chunks = await this.#localChunker.chunks(blocks);
      scanned = position + 1;
      await pass.add(
        pageId,
        chunks.filter((chunk) => matchedTerms(chunk.text, bannedTerms).length === 0),
      );
      report();
      await pass.checkpointIfDue();
    }

    await pass.finish();
    report();
  }

  #now(): number {
    return (this.#options.now ?? Date.now)();
  }

  /** Block UUIDs whose text contains the query's most distinctive words, most matches first. */
  async #exactMatches(query: string): Promise<string[]> {
    const terms = exactTerms(query);
    if (terms.length === 0) return [];

    // Exact matching is an extra signal: a term too common for one bounded
    // query (or any lookup failure) just contributes nothing.
    const results = await Promise.all(
      terms.map((term) => this.#options.graph.searchBlocks(term).catch(() => [] as number[])),
    );
    const counts = new Map<number, number>();
    for (const ids of results) for (const id of ids) counts.set(id, (counts.get(id) ?? 0) + 1);
    const ranked = [...counts.entries()]
      .sort((first, second) => second[1] - first[1])
      .slice(0, EXACT_CANDIDATES)
      .map(([id]) => id);
    if (ranked.length === 0) return [];

    const nodes = await this.#options.graph.byIds(ranked);
    return nodes.flatMap((node) => (node.uuid === null || isPage(node) ? [] : [node.uuid.toLowerCase()]));
  }
}
