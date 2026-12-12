import { StreamingSha256 } from './artifact-integrity.ts';
import { NATIVE_MODEL_MANIFESTS } from './native-model-manifests.ts';
import type { NativeModelFile, NativeModelManifest } from './native-model-manifests.ts';

/**
 * The only network path for browser-local models. A request is fetched only
 * when it names an approved model, at exactly its pinned revision, and a file
 * listed in that model's manifest; every byte is then checked against the
 * listed size and SHA-256 before transformers.js can cache or load it.
 *
 * transformers.js 4.3.2 drops the caller's revision in a few metadata probes
 * (`pipeline()` reads the config again to list expected files; tokenizer and
 * image-processor probes do the same) and so asks for `main`. `main` is
 * therefore an alias of the pinned commit: the request goes to that commit and
 * its bytes are checked like any other, and a copy already cached at the
 * pinned revision answers it without the network (so a downloaded model
 * starts offline). Every other revision is refused.
 */

/** `url` is set when the request must be sent to the pinned commit instead of the URL asked for. */
export type ModelFileRequest = { manifest: NativeModelManifest; file: NativeModelFile; url?: string };

/** The revision transformers.js falls back to when a probe loses the caller's revision. */
const DEFAULT_REVISION = 'main';
/** Cache bucket remembering which already-cached files were verified (URL -> SHA-256). */
export const NATIVE_MODEL_VERIFICATION_CACHE = 'logseq-ai-model-verification';

function refused(message: string): Error {
  return new Error('Native Hugging Face runtime: ' + message);
}

/**
 * Classifies a model asset URL. A listed file returns its manifest entry. A
 * path inside an approved repo at its pinned revision that is not listed
 * (an optional file transformers.js probes) returns 'not-listed' and is
 * answered with a 404 without any network request. Anything else is refused.
 */
export function classifyModelRequest(input: string | URL, manifests: readonly NativeModelManifest[] = NATIVE_MODEL_MANIFESTS): ModelFileRequest | 'not-listed' {
  let url: URL;
  try {
    url = new URL(String(input));
  } catch {
    throw refused('refused a relative model asset URL');
  }
  if (url.protocol !== 'https:' || url.hostname !== 'huggingface.co' || url.port !== '' || url.username !== '' || url.password !== '') {
    throw refused('refused a non-Hugging-Face model asset');
  }
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    throw refused('refused a malformed model asset path');
  }
  for (const manifest of manifests) {
    const prefix = `/${manifest.id}/resolve/`;
    if (!path.startsWith(prefix)) continue;
    const rest = path.slice(prefix.length);
    const slash = rest.indexOf('/');
    const revision = slash === -1 ? rest : rest.slice(0, slash);
    const aliased = revision === DEFAULT_REVISION;
    if (revision !== manifest.revision && revision !== manifest.commit && !aliased) throw refused('refused a model asset outside its pinned revision');
    const filePath = slash === -1 ? '' : rest.slice(slash + 1);
    if (filePath.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) throw refused('refused a malformed model asset path');
    const file = manifest.files.find((candidate) => candidate.path === filePath);
    if (!file) return 'not-listed';
    return aliased ? { manifest, file, url: `https://huggingface.co/${manifest.id}/resolve/${manifest.commit}/${file.path}` } : { manifest, file };
  }
  throw refused('refused an asset outside the approved local model catalog');
}

/** Passes a response body through, failing it at the end unless size and SHA-256 match. */
export function verifiedModelResponse(response: Response, file: NativeModelFile): Response {
  if (!response.body) throw refused(`model file ${file.path} had no body`);
  const hash = new StreamingSha256();
  let bytes = 0;
  const verifier = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > file.size) {
        controller.error(refused(`model file ${file.path} is larger than its pinned size`));
        return;
      }
      hash.update(chunk);
      controller.enqueue(chunk);
    },
    flush(controller) {
      if (bytes !== file.size) controller.error(refused(`model file ${file.path} has ${bytes} bytes; ${file.size} are pinned`));
      else if (hash.digestHex() !== file.sha256) controller.error(refused(`model file ${file.path} does not match its pinned SHA-256`));
    },
  });
  const headers = new Headers(response.headers);
  // The body is re-streamed; a transfer encoding must not claim otherwise.
  headers.delete('content-encoding');
  return new Response(response.body.pipeThrough(verifier), { status: response.status, statusText: response.statusText, headers });
}

/** Looks a URL up in transformers.js's model cache. */
export type CachedModelLookup = (url: string) => Promise<Response | undefined>;

/** How long Hugging Face may take to start answering before a download fails. */
export const MODEL_HEADERS_TIMEOUT_MS = 30_000;

/**
 * A dead or filtered connection would otherwise hang forever, and the GPU
 * worker runs one job at a time, so every later question would wait behind
 * it. Only the wait for the response headers is bounded: a large download
 * that has started keeps streaming.
 */
async function fetchWithHeadersTimeout(fetcher: (url: string, init?: RequestInit) => Promise<Response>, url: string, init: RequestInit | undefined, timeoutMs: number): Promise<Response> {
  const controller = new AbortController();
  const outer = init?.signal ?? null;
  if (outer?.aborted) controller.abort(outer.reason);
  else outer?.addEventListener('abort', () => controller.abort(outer.reason), { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await fetcher(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (timedOut) throw refused(`huggingface.co did not answer within ${Math.round(timeoutMs / 1000)} s. Check the network, then try again.`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** The fetch transformers.js uses for every browser-local model asset. */
export function verifyingModelFetch(fetcher: (url: string, init?: RequestInit) => Promise<Response>, manifests: readonly NativeModelManifest[] = NATIVE_MODEL_MANIFESTS, cached?: CachedModelLookup, headersTimeoutMs = MODEL_HEADERS_TIMEOUT_MS) {
  return async (input: string | URL, init?: unknown): Promise<Response> => {
    const request = classifyModelRequest(input, manifests);
    if (request === 'not-listed') return new Response(null, { status: 404, statusText: 'Not listed in the pinned model manifest' });
    if (request.url && cached) {
      const { manifest, file } = request;
      for (const url of [`https://huggingface.co/${manifest.id}/resolve/${manifest.revision}/${file.path}`, request.url]) {
        const hit = await cached(url);
        if (hit?.body) return verifiedModelResponse(hit, file);
      }
    }
    const response = await fetchWithHeadersTimeout(fetcher, request.url ?? String(input), init as RequestInit | undefined, headersTimeoutMs);
    // 206 answers transformers.js's one-byte size probe (`Range: bytes=0-0`), which it never caches or loads.
    if (response.status !== 200) return response;
    return verifiedModelResponse(response, request.file);
  };
}

/** The slice of the Cache Storage API this uses (a real `Cache` satisfies it). */
export type CacheLike = {
  keys(): Promise<readonly Request[]>;
  match(request: Request | string): Promise<Response | undefined>;
  delete(request: Request | string): Promise<boolean>;
  put?(request: string, response: Response): Promise<void>;
};

export type CachedVerificationResult = { verified: number; removed: number };

/**
 * Files cached before verification existed were never checked. This hashes
 * each cached file of one model once (remembering the result in its own cache
 * bucket) and deletes any entry that does not match, so it is downloaded again
 * through the verifying fetch.
 */
export async function verifyCachedModelFiles(
  manifest: NativeModelManifest,
  assets: CacheLike,
  verified: CacheLike | null,
  onFile?: (file: NativeModelFile) => void,
): Promise<CachedVerificationResult> {
  const result: CachedVerificationResult = { verified: 0, removed: 0 };
  for (const entry of await assets.keys()) {
    let request: ModelFileRequest | 'not-listed';
    try {
      request = classifyModelRequest(entry.url, [manifest]);
    } catch {
      continue;
    }
    if (request === 'not-listed') continue;
    const { file } = request;
    const remembered = await verified?.match(entry.url);
    if (remembered && (await remembered.text()) === file.sha256) continue;
    onFile?.(file);
    const cached = await assets.match(entry);
    let matches = false;
    if (cached?.body) {
      const hash = new StreamingSha256();
      let bytes = 0;
      const reader = cached.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.byteLength;
        if (bytes > file.size) break;
        hash.update(value);
      }
      matches = bytes === file.size && hash.digestHex() === file.sha256;
    }
    if (matches) {
      result.verified += 1;
      await verified?.put?.(entry.url, new Response(file.sha256));
    } else {
      result.removed += 1;
      await assets.delete(entry);
    }
  }
  return result;
}
