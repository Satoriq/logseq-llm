import { toBytes } from '../../../../core/src/shared/units.ts';
/** Keep an active native RAG embedding batch bounded before it crosses the Worker boundary. */
export const MAX_LOCAL_EMBEDDING_TEXTS = 64;
export const MAX_LOCAL_EMBEDDING_TEXT_BYTES = toBytes({ kibibytes: 128 });
export const MAX_LOCAL_EMBEDDING_REQUEST_BYTES = toBytes({ kibibytes: 512 });

const encoder = new TextEncoder();

/**
 * Accepts an empty batch (which is a no-op after preparation), but refuses
 * oversized or non-text payloads before they are cloned into the GPU worker.
 */
export function assertLocalEmbeddingTexts(value: unknown): asserts value is readonly string[] {
  if (!Array.isArray(value) || value.length > MAX_LOCAL_EMBEDDING_TEXTS) {
    throw new Error(`local embedding input must contain at most ${MAX_LOCAL_EMBEDDING_TEXTS} text values`);
  }

  let totalBytes = 0;

  for (const text of value) {
    if (typeof text !== 'string') throw new Error('local embedding input must contain only text values');

    const bytes = encoder.encode(text).byteLength;

    if (bytes > MAX_LOCAL_EMBEDDING_TEXT_BYTES) {
      throw new Error(`local embedding text must be at most ${MAX_LOCAL_EMBEDDING_TEXT_BYTES} bytes`);
    }

    if (bytes > MAX_LOCAL_EMBEDDING_REQUEST_BYTES - totalBytes) {
      throw new Error(`local embedding input must be at most ${MAX_LOCAL_EMBEDDING_REQUEST_BYTES} bytes`);
    }

    totalBytes += bytes;
  }
}

export function isLocalEmbeddingTexts(value: unknown): value is string[] {
  try {
    assertLocalEmbeddingTexts(value);
    return true;
  } catch {
    return false;
  }
}
