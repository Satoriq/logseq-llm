import type { RagChunk } from '../../../../core/src/rag/rag-chunker.ts';
import { pluginEngineGraphStorageScope, ScopedFileStorage } from '../storage/index.ts';
import type { FileStorageLike } from '../storage/index.ts';
import {
  emptyManifest,
  NATIVE_RAG_LEGACY_INDEX_KEY,
  NATIVE_RAG_MANIFEST_KEY,
  shardKey,
  STORED_INDEX_PREFIX,
  usableManifest,
} from './rag-manifest.ts';
import type { Manifest } from './rag-manifest.ts';
import type { RagVectorStorePort } from './vector-store.ts';

const SHARD_TARGET_ENTRIES = 1_000;
const STORED_HASH_CHARS = 24;

/** A page as the indexer tracks it; its vectors live in the vector store. */
type PageState = { shard: number; uuids: string[]; hashes: string[] };

/**
 * One page's fragments. A null vector means the page already has a fragment
 * with that hash, and the store reuses its vector.
 */
export type IndexedPage = {
  pageId: number;
  chunks: readonly RagChunk[];
  vectors: readonly (Uint16Array | null)[];
  policy: number;
};

export type StoredIndexOptions = {
  graphName: string;
  storage: FileStorageLike;
  vectors: RagVectorStorePort;
  now: () => number;
};

export function storedHash(chunk: RagChunk): string {
  return chunk.sourceHash.slice(0, STORED_HASH_CHARS);
}

/**
 * One graph's saved index: the manifest, the pages it covers and the shards
 * that hold their vectors. It keeps the three consistent and loads each only
 * when it is first needed. Callers serialize changes.
 */
export class StoredIndex {
  readonly #options: StoredIndexOptions;
  readonly #vectors: RagVectorStorePort;
  #storage: ScopedFileStorage | null = null;
  #loadedGeneration = -1;
  #manifestLoaded = false;
  #shardsLoaded = false;
  #manifest: Manifest | null = null;
  readonly #pages = new Map<number, PageState>();
  readonly #shardSizes = new Map<number, number>();
  readonly #dirtyShards = new Set<number>();

  constructor(options: StoredIndexOptions) {
    this.#options = options;
    this.#vectors = options.vectors;
  }

  /** The manifest once loaded; null when no usable index exists. */
  get manifest(): Manifest | null {
    return this.#manifest;
  }

  get isEmpty(): boolean {
    return this.#pages.size === 0;
  }

  /** The manifest during an update. Clearing the index meanwhile ends the update. */
  openManifest(): Manifest {
    if (!this.#manifest) throw new Error('Native RAG index was cleared while it was being updated.');

    return this.#manifest;
  }

  fragmentHashes(pageId: number): readonly string[] {
    return this.#pages.get(pageId)?.hashes ?? [];
  }

  pagesWithAnyBlock(uuids: ReadonlySet<string>): number[] {
    return [...this.#pages].filter(([, page]) => page.uuids.some((uuid) => uuids.has(uuid))).map(([pageId]) => pageId);
  }

  async ensureManifest(): Promise<void> {
    if (this.#manifestLoaded) return;

    this.#manifest = usableManifest(await (await this.#storageFor()).getItem(NATIVE_RAG_MANIFEST_KEY));
    this.#manifestLoaded = true;
  }

  async ensureShards(): Promise<void> {
    await this.ensureManifest();
    // A restarted vector worker has lost its vectors: load them again.
    if (this.#shardsLoaded && this.#loadedGeneration === this.#vectors.generation) return;

    const generation = this.#vectors.generation;
    this.#pages.clear();
    this.#shardSizes.clear();
    await this.#vectors.clear();

    if (this.#manifest) {
      await this.#loadShards(this.#manifest);
      await this.#dropDamagedPages();
      for (const page of this.#pages.values()) this.#resizeShard(page.shard, page.uuids.length);
    }

    this.#shardsLoaded = true;
    this.#loadedGeneration = generation;
  }

  /** The manifest to build on: the existing one, or a new one after removing every older index. */
  async openForBuild(): Promise<Manifest> {
    await this.ensureShards();
    const storage = await this.#storageFor();

    if (!this.#manifest) {
      await this.#removeStoredValues(storage);
      this.#pages.clear();
      this.#shardSizes.clear();
      await this.#vectors.clear();
      this.#manifest = emptyManifest(this.#options.now());
    } else if ((await storage.getItem(NATIVE_RAG_LEGACY_INDEX_KEY).catch(() => undefined)) !== undefined) {
      // v1 stored every chunk's text; later versions never need it.
      await storage.removeItem(NATIVE_RAG_LEGACY_INDEX_KEY);
    }

    return this.#manifest;
  }

  /** Removes every stored index value for this graph, of any store version. */
  async reset(): Promise<void> {
    await this.#removeStoredValues(await this.#storageFor());
    await this.#vectors.clear();
    this.#manifest = null;
    this.#manifestLoaded = true;
    this.#shardsLoaded = true;
    this.#loadedGeneration = this.#vectors.generation;
    this.#pages.clear();
    this.#shardSizes.clear();
    this.#dirtyShards.clear();
  }

  /** Drops pages that no longer exist in the graph. */
  async keepOnly(current: ReadonlySet<number>): Promise<void> {
    const manifest = this.openManifest();
    for (const pageId of [...this.#pages.keys()]) if (!current.has(pageId)) await this.#removePage(pageId);
    for (const key of Object.keys(manifest.pages)) if (!current.has(Number(key))) delete manifest.pages[key];
  }

  async setPage({ pageId, chunks, vectors, policy }: IndexedPage): Promise<void> {
    const manifest = this.openManifest();
    const previous = this.#pages.get(pageId);

    if (chunks.length === 0) {
      await this.#removePage(pageId);
      manifest.pages[String(pageId)] = { shard: -1, policy, count: 0 };
      return;
    }

    if (previous) this.#resizeShard(previous.shard, -previous.uuids.length);

    const shard = previous ? previous.shard : this.#openShard(manifest);
    const items = chunks.map((chunk, index) => ({
      uuid: chunk.sourceUuid,
      ordinal: chunk.ordinal,
      hash: storedHash(chunk),
      vector: vectors[index] ?? null,
    }));
    this.#dirtyShards.add(shard);
    await this.#vectors.setPage(pageId, shard, items);
    this.#pages.set(pageId, { shard, uuids: items.map((item) => item.uuid), hashes: items.map((item) => item.hash) });
    this.#resizeShard(shard, items.length);
    if (!manifest.shards.includes(shard)) manifest.shards.push(shard);

    manifest.pages[String(pageId)] = { shard, policy, count: items.length };
  }

  /** Shards first, then the manifest, so a manifest never points at vectors that were not written. */
  async write(): Promise<void> {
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
    manifest.updatedAt = this.#options.now();
    await storage.setItem(NATIVE_RAG_MANIFEST_KEY, JSON.stringify(manifest));
  }

  async #storageFor(): Promise<ScopedFileStorage> {
    this.#storage ??= new ScopedFileStorage(
      this.#options.storage,
      await pluginEngineGraphStorageScope(this.#options.graphName),
    );
    return this.#storage;
  }

  async #removeStoredValues(storage: ScopedFileStorage): Promise<void> {
    for (const key of await storage.allKeys()) {
      if (key.startsWith(STORED_INDEX_PREFIX)) await storage.removeItem(key);
    }
  }

  async #loadShards(manifest: Manifest): Promise<void> {
    const storage = await this.#storageFor();
    const pagesByShard = new Map<number, number[]>();

    for (const [key, page] of Object.entries(manifest.pages)) {
      if (page.count > 0) pagesByShard.set(page.shard, [...(pagesByShard.get(page.shard) ?? []), Number(key)]);
    }

    for (const shard of manifest.shards) {
      const pageIds = pagesByShard.get(shard);
      if (!pageIds) continue;

      // This frame only reads the stored text; the vector store parses and decodes it.
      const raw = await storage.getItem(shardKey(shard));

      for (const page of await this.#vectors.loadShard({ shard, raw, dims: manifest.dims, pageIds })) {
        this.#pages.set(page.pageId, { shard, uuids: page.uuids, hashes: page.hashes });
      }
    }
  }

  /** A page whose vectors did not load (a damaged or missing shard) is simply indexed again by the next build. */
  async #dropDamagedPages(): Promise<void> {
    const manifest = this.openManifest();

    for (const [key, page] of Object.entries(manifest.pages)) {
      const pageId = Number(key);
      const loaded = this.#pages.get(pageId);
      if (page.count <= 0 || loaded?.uuids.length === page.count) continue;

      delete manifest.pages[key];

      if (loaded) {
        this.#pages.delete(pageId);
        await this.#vectors.removePage(pageId);
      }

      manifest.complete = false;
    }
  }

  async #removePage(pageId: number): Promise<void> {
    const page = this.#pages.get(pageId);
    if (!page) return;

    this.#resizeShard(page.shard, -page.uuids.length);
    this.#dirtyShards.add(page.shard);
    this.#pages.delete(pageId);
    await this.#vectors.removePage(pageId);
  }

  #resizeShard(shard: number, change: number): void {
    this.#shardSizes.set(shard, (this.#shardSizes.get(shard) ?? 0) + change);
  }

  #openShard(manifest: Manifest): number {
    const last = manifest.shards.at(-1);
    if (last !== undefined && (this.#shardSizes.get(last) ?? 0) < SHARD_TARGET_ENTRIES) return last;

    return manifest.shards.length === 0 ? 0 : Math.max(...manifest.shards) + 1;
  }
}
