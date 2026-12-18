import type { DigestPort } from '../../../../core/src/contracts/runtime.ts';
import { PLUGIN_ENGINE_STORAGE_SCOPE } from './file-storage.ts';
import { bytesToHex } from '../../../../core/src/shared/hex.ts';
import { CONTROL_CHARACTER } from '../../../../core/src/shared/text-patterns.ts';

const SHA256_HEX = /^[a-f0-9]{64}$/iu;

/** Change only with an explicit graph-scoped engine-state migration. */
export const PLUGIN_ENGINE_GRAPH_STORAGE_SCOPE_VERSION = 'g1';
export const MAX_PLUGIN_ENGINE_GRAPH_NAME_LENGTH = 300;

// Keep the v0.1.52 chat domain byte-for-byte stable: audit joins this graph
// root rather than silently orphaning journals already created by that build.
const GRAPH_SCOPE_COMPATIBILITY_DOMAIN = 'logseq-ai/plugin-engine/chat-scope/v1\0';
const encoder = new TextEncoder();

const browserDigest: DigestPort = {
  async sha256(value: string): Promise<string> {
    if (!globalThis.crypto?.subtle) {
      throw new Error('Web Crypto SHA-256 is unavailable for graph-scoped plugin-engine storage');
    }

    const bytes = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(value)));
    return bytesToHex(bytes);
  },
};

function assertGraphName(value: unknown): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.trim() === '' ||
    value.length > MAX_PLUGIN_ENGINE_GRAPH_NAME_LENGTH ||
    CONTROL_CHARACTER.test(value)
  ) {
    throw new Error('plugin-engine graph-scoped storage requires an active Logseq graph name');
  }
}

/**
 * Generates a scope whose only graph-derived segment is a domain-separated
 * SHA-256 digest. Graph names therefore never appear in FileStorage keys;
 * callers retain their own fixed state directories below this graph identity.
 */
export async function pluginEngineGraphStorageScope(
  graph: string,
  digest: DigestPort = browserDigest,
): Promise<string> {
  assertGraphName(graph);
  const hash = await digest.sha256(GRAPH_SCOPE_COMPATIBILITY_DOMAIN + graph);

  if (typeof hash !== 'string' || !SHA256_HEX.test(hash)) {
    throw new Error('plugin-engine graph scope digest returned an invalid SHA-256 value');
  }

  return `${PLUGIN_ENGINE_STORAGE_SCOPE}/graphs/${PLUGIN_ENGINE_GRAPH_STORAGE_SCOPE_VERSION}-${hash.toLowerCase()}`;
}
