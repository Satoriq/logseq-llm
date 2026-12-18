import type { RagStoreReply, RagStoreRequest } from './vector-store-protocol.ts';
import type { RagPageMeta, RagStoreItem, RagVectorHit, RagVectorStorePort } from './vector-store.ts';

/** The parts of a dedicated Worker this connection uses (a fake in tests). */
export interface RagStoreWorkerLike {
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'error', listener: (event: { message?: string }) => void): void;
  postMessage(message: RagStoreRequest, transfer?: Transferable[]): void;
  terminate(): void;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type RequestBody = DistributiveOmit<RagStoreRequest, 'id' | 'store'>;

/**
 * One vector worker shared by every graph's index. If the worker dies, every
 * pending call fails, `generation` goes up and the next call starts a fresh
 * worker; each index sees the new generation and loads its shards again.
 */
export class RagStoreConnection {
  readonly #create: () => RagStoreWorkerLike;
  #worker: RagStoreWorkerLike | null = null;
  #nextId = 1;
  #pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  #generation = 0;

  constructor(create: () => RagStoreWorkerLike) {
    this.#create = create;
  }

  get generation(): number {
    return this.#generation;
  }

  call(store: string, body: RequestBody, transfer: Transferable[] = []): Promise<unknown> {
    const worker = this.#ensureWorker();
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });

      try {
        worker.postMessage({ ...body, id, store } as RagStoreRequest, transfer);
      } catch (error) {
        this.#pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  /** A graph's store; its calls go through this connection. */
  store(name: string): RagVectorStorePort {
    const call = (body: RequestBody, transfer?: Transferable[]) => this.call(name, body, transfer);
    const currentGeneration = () => this.generation;
    return {
      get generation() {
        return currentGeneration();
      },
      clear: async () => {
        await call({ op: 'clear' });
      },
      loadShard: async (source) =>
        (await call({ op: 'load-shard', ...source, pageIds: [...source.pageIds] })) as RagPageMeta[],
      setPage: async (pageId, shard, items: readonly RagStoreItem[]) => {
        // New vectors are handed over (not copied); the indexer does not use them again.
        const transfer = items.flatMap((item) => (item.vector ? [item.vector.buffer as ArrayBuffer] : []));
        await call({ op: 'set-page', pageId, shard, items: items.map((item) => ({ ...item })) }, [
          ...new Set(transfer),
        ]);
      },
      removePage: async (pageId) => {
        await call({ op: 'remove-page', pageId });
      },
      serialize: async (shard, dims) => (await call({ op: 'serialize', shard, dims })) as string | null,
      search: async (query, limit) => (await call({ op: 'search', query, limit })) as RagVectorHit[],
      dispose: async () => {
        await call({ op: 'dispose' });
      },
    };
  }

  terminate(): void {
    this.#rejectAll(new Error('Native RAG vector worker was stopped.'));
  }

  #ensureWorker(): RagStoreWorkerLike {
    if (this.#worker) return this.#worker;

    const worker = this.#create();
    worker.addEventListener('message', (event) => {
      if (this.#worker !== worker) return;

      const reply = event.data as RagStoreReply | null;
      if (!reply || typeof reply !== 'object' || !Number.isSafeInteger(reply.id)) return;

      const pending = this.#pending.get(reply.id);
      if (!pending) return;

      this.#pending.delete(reply.id);

      if (reply.ok) pending.resolve(reply.value);
      else {
        pending.reject(new Error(typeof reply.error === 'string' ? reply.error : 'Native RAG vector worker failed.'));
      }
    });
    worker.addEventListener('error', (event) => {
      if (this.#worker !== worker) return;

      this.#rejectAll(new Error(`Native RAG vector worker stopped${event.message ? `: ${event.message}` : ''}.`));
    });
    this.#worker = worker;
    return worker;
  }

  #rejectAll(error: Error): void {
    const worker = this.#worker;
    this.#worker = null;
    this.#generation += 1;
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();

    try {
      worker?.terminate();
    } catch {
      // Already gone.
    }
  }
}

export function startRagStoreConnection(): RagStoreConnection {
  return new RagStoreConnection(
    () =>
      new Worker(new URL('./rag-store-worker.ts', import.meta.url), {
        type: 'module',
      }) as unknown as RagStoreWorkerLike,
  );
}
