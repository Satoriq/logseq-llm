import { handleRagStoreRequest } from './vector-store-protocol.ts';
import type { RagStoreReply } from './vector-store-protocol.ts';
import type { RagVectorStore } from './vector-store.ts';

/**
 * The native RAG vector worker: shard parsing, float16 decoding and scoring
 * run here, off the plugin frame, so a question never blocks Logseq. It has no
 * GPU, network, graph or storage access; it only answers the plugin frame.
 */
type WorkerScope = {
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: RagStoreReply): void;
};

const scope = globalThis as unknown as WorkerScope;
const stores = new Map<string, RagVectorStore>();

scope.addEventListener('message', (event) => {
  const reply = handleRagStoreRequest(stores, event.data);
  if (reply) scope.postMessage(reply);
});
