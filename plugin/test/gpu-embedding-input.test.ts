import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_LOCAL_EMBEDDING_REQUEST_BYTES,
  MAX_LOCAL_EMBEDDING_TEXT_BYTES,
  MAX_LOCAL_EMBEDDING_TEXTS,
  assertLocalEmbeddingTexts,
  isLocalEmbeddingTexts,
} from '../src/engine/gpu/embedding-input.ts';
import { isGpuWorkerRequest } from '../src/engine/gpu/gpu-worker-protocol.ts';

test('native RAG embedding input is bounded before it crosses a GPU worker', () => {
  assert.doesNotThrow(() => assertLocalEmbeddingTexts([]));
  assert.doesNotThrow(() => assertLocalEmbeddingTexts(Array.from({ length: MAX_LOCAL_EMBEDDING_TEXTS }, () => 'ok')));
  assert.throws(
    () => assertLocalEmbeddingTexts(Array.from({ length: MAX_LOCAL_EMBEDDING_TEXTS + 1 }, () => 'ok')),
    /at most 64 text values/,
  );
  assert.throws(
    () => assertLocalEmbeddingTexts(['x'.repeat(MAX_LOCAL_EMBEDDING_TEXT_BYTES + 1)]),
    /at most 131072 bytes/,
  );
  assert.throws(
    () => assertLocalEmbeddingTexts(Array.from({ length: 5 }, () => 'x'.repeat(MAX_LOCAL_EMBEDDING_TEXT_BYTES))),
    new RegExp(`at most ${MAX_LOCAL_EMBEDDING_REQUEST_BYTES} bytes`),
  );
  assert.equal(isLocalEmbeddingTexts([42]), false);
  assert.equal(
    isGpuWorkerRequest({
      id: 'gpu-1',
      type: 'embed-rag-batched',
      texts: ['x'.repeat(MAX_LOCAL_EMBEDDING_TEXT_BYTES + 1)],
    }),
    false,
  );
  assert.equal(isGpuWorkerRequest({ id: 'x'.repeat(201), type: 'probe' }), false);
});
