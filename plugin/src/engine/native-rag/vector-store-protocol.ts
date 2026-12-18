import { errorMessage } from '../../../../core/src/shared/errors.ts';
import { isRecord } from '../../../../core/src/shared/guards.ts';
import { RagVectorStore } from './vector-store.ts';
import type { RagShardSource, RagStoreItem } from './vector-store.ts';

/** The messages between the plugin frame and the vector worker. */

const MAX_STORE_NAME_CHARS = 300;

export type RagStoreRequest =
  | { id: number; store: string; op: 'clear' }
  | ({ id: number; store: string; op: 'load-shard' } & RagShardSource)
  | { id: number; store: string; op: 'set-page'; pageId: number; shard: number; items: RagStoreItem[] }
  | { id: number; store: string; op: 'remove-page'; pageId: number }
  | { id: number; store: string; op: 'serialize'; shard: number; dims: number }
  | { id: number; store: string; op: 'search'; query: Float32Array; limit: number }
  | { id: number; store: string; op: 'dispose' };

export type RagStoreReply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

function validItems(value: unknown): value is RagStoreItem[] {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        isRecord(item) &&
        typeof item.uuid === 'string' &&
        isCount(item.ordinal) &&
        typeof item.hash === 'string' &&
        (item.vector === null || item.vector instanceof Uint16Array),
    )
  );
}

type RequestFields = Record<string, unknown>;
type StoreOperation = (request: RequestFields, store: () => RagVectorStore) => unknown;

function loadShard(request: RequestFields, store: () => RagVectorStore): unknown {
  const { shard, raw, dims, pageIds } = request;

  if (
    !isCount(shard) ||
    !isCount(dims) ||
    !(raw === undefined || typeof raw === 'string') ||
    !Array.isArray(pageIds) ||
    !pageIds.every(isCount)
  ) {
    throw new Error('Invalid native RAG shard load.');
  }

  return store().loadShard({ shard, raw, dims, pageIds });
}

function setPage({ pageId, shard, items }: RequestFields, store: () => RagVectorStore): unknown {
  if (!isCount(pageId) || !isCount(shard) || !validItems(items)) throw new Error('Invalid native RAG page update.');

  store().setPage(pageId, shard, items);
  return null;
}

/** Each operation checks its own fields before it opens the store. */
const STORE_OPERATIONS = new Map<unknown, StoreOperation>(
  Object.entries({
    clear: (_request, store) => {
      store().clear();
      return null;
    },
    'load-shard': loadShard,
    'set-page': setPage,
    'remove-page': ({ pageId }, store) => {
      if (!isCount(pageId)) throw new Error('Invalid native RAG page removal.');

      store().removePage(pageId);
      return null;
    },
    serialize: ({ shard, dims }, store) => {
      if (!isCount(shard) || !isCount(dims)) throw new Error('Invalid native RAG shard request.');

      return store().serialize(shard, dims);
    },
    search: ({ query, limit }, store) => {
      if (!(query instanceof Float32Array) || !isCount(limit)) throw new Error('Invalid native RAG search.');

      return store().search(query, limit);
    },
  } satisfies Record<Exclude<RagStoreRequest['op'], 'dispose'>, StoreOperation>),
);

function storeNamed(stores: Map<string, RagVectorStore>, name: string): RagVectorStore {
  const store = stores.get(name) ?? new RagVectorStore();
  stores.set(name, store);
  return store;
}

function applyRequest(stores: Map<string, RagVectorStore>, request: RequestFields): unknown {
  const name = request.store;

  if (typeof name !== 'string' || name === '' || name.length > MAX_STORE_NAME_CHARS) {
    throw new Error('Native RAG store request has no store name.');
  }

  if (request.op === 'dispose') {
    stores.delete(name);
    return null;
  }

  const operation = STORE_OPERATIONS.get(request.op);
  if (!operation) throw new Error('Unknown native RAG store request.');

  return operation(request, () => storeNamed(stores, name));
}

/**
 * Applies one request to the named graph store. The worker entry is only this
 * plus `postMessage`; tests call it directly. Requests come from the plugin's
 * own frame, but are still checked before use.
 */
export function handleRagStoreRequest(stores: Map<string, RagVectorStore>, request: unknown): RagStoreReply | null {
  if (!isRecord(request) || !Number.isSafeInteger(request.id)) return null;

  const id = request.id as number;

  try {
    return { id, ok: true, value: applyRequest(stores, request) };
  } catch (error) {
    return { id, ok: false, error: errorMessage(error, String(error)) };
  }
}
