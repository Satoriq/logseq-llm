import type { RagChunk } from '../../../../core/src/rag/rag-chunker.ts';
import { storedHash } from './stored-index.ts';
import type { StoredIndex } from './stored-index.ts';
import { toFloat16 } from './vector-codec.ts';

const CHECKPOINT_EVERY_EMBEDDED = 256;
const CHECKPOINT_EVERY_MS = 30_000;

type PendingPage = { pageId: number; chunks: RagChunk[]; vectors: (Uint16Array | null)[]; missing: number };

export type IndexingPassOptions = {
  index: StoredIndex;
  embed: (texts: readonly string[], onEmbedded?: (count: number) => void) => Promise<number[][]>;
  report?: (inFlight: number) => void;
  embedJobSize: number;
  /** The privacy snapshot's version these pages were rendered with. */
  policy: number;
  now: () => number;
};

export type IndexingProgress = { pages: number; embedded: number; reused: number; chunks: number };

/**
 * Embeds the fragments of the pages it is given whose hash is new. GPU jobs
 * span pages, and the store is checkpointed regularly so an interruption
 * loses little.
 */
export class IndexingPass {
  readonly #options: IndexingPassOptions;
  #pending: PendingPage[] = [];
  readonly #queue: { page: PendingPage; index: number }[] = [];
  readonly #progress: IndexingProgress = { pages: 0, embedded: 0, reused: 0, chunks: 0 };
  #sinceCheckpoint = 0;
  #lastCheckpoint: number;

  constructor(options: IndexingPassOptions) {
    this.#options = options;
    this.#lastCheckpoint = options.now();
  }

  get progress(): IndexingProgress {
    return { ...this.#progress };
  }

  async add(pageId: number, chunks: RagChunk[]): Promise<void> {
    const known = new Set(this.#options.index.fragmentHashes(pageId));
    const page: PendingPage = { pageId, chunks, vectors: chunks.map(() => null), missing: 0 };
    chunks.forEach((chunk, index) => {
      if (known.has(storedHash(chunk))) {
        this.#progress.reused += 1;
      } else {
        page.missing += 1;
        this.#queue.push({ page, index });
      }
    });
    this.#progress.chunks += chunks.length;
    this.#pending.push(page);
    while (this.#queue.length >= this.#options.embedJobSize) await this.#runJob();

    await this.#storeReadyPages();
  }

  async finish(): Promise<void> {
    while (this.#queue.length > 0) await this.#runJob();

    await this.#storeReadyPages();
  }

  async checkpointIfDue(): Promise<void> {
    const isDue =
      this.#sinceCheckpoint >= CHECKPOINT_EVERY_EMBEDDED ||
      (this.#sinceCheckpoint > 0 && this.#options.now() - this.#lastCheckpoint >= CHECKPOINT_EVERY_MS);
    if (!isDue) return;

    await this.#options.index.write();
    this.#sinceCheckpoint = 0;
    this.#lastCheckpoint = this.#options.now();
  }

  async #storeReadyPages(): Promise<void> {
    const ready = this.#pending.filter((page) => page.missing === 0);
    this.#pending = this.#pending.filter((page) => page.missing > 0);

    for (const { pageId, chunks, vectors } of ready) {
      await this.#options.index.setPage({ pageId, chunks, vectors, policy: this.#options.policy });
      this.#progress.pages += 1;
    }
  }

  async #runJob(): Promise<void> {
    const job = this.#queue.splice(0, this.#options.embedJobSize);
    const vectors = await this.#options.embed(
      job.map(({ page, index }) => page.chunks[index]?.text ?? ''),
      this.#options.report,
    );
    if (vectors.length !== job.length) throw new Error('Native RAG embedding returned an unexpected batch size.');

    for (const [position, { page, index }] of job.entries()) {
      page.vectors[index] = this.#checkedVector(vectors[position] ?? []);
      page.missing -= 1;
    }

    this.#progress.embedded += job.length;
    this.#sinceCheckpoint += job.length;
    this.#options.report?.(0);
  }

  /** Every vector in one index has the same size; the first one sets it. */
  #checkedVector(values: number[]): Uint16Array {
    const manifest = this.#options.index.openManifest();
    const vector = toFloat16(values);
    if (manifest.dims === 0) manifest.dims = vector.length;
    if (vector.length !== manifest.dims) throw new Error('Native RAG embedding returned an unexpected vector size.');

    return vector;
  }
}
