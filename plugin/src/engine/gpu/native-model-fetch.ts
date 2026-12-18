import { StreamingSha256 } from './artifact-integrity.ts';
import { NATIVE_MODEL_MANIFESTS } from './native-model-manifests.ts';
import type { NativeModelFile, NativeModelManifest } from './native-model-manifests.ts';
import { MS_PER_SECOND } from '../../../../core/src/shared/units.ts';
import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';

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

const HUGGING_FACE_ORIGIN = 'https://huggingface.co';
const UNSAFE_PATH_SEGMENTS = new Set(['', '.', '..']);
/** Cache bucket remembering which already-cached files were verified (URL -> SHA-256). */
export const NATIVE_MODEL_VERIFICATION_CACHE = 'logseq-ai-model-verification';

function runtimeError(message: string): Error {
  return new Error(`Native Hugging Face runtime: ${message}`);
}

/** The decoded path of an asset on huggingface.co itself; every other address is refused. */
function huggingFacePath(input: string | URL): string {
  let url: URL;

  try {
    url = new URL(String(input));
  } catch {
    throw runtimeError('refused a relative model asset URL');
  }

  // The origin covers scheme, host and port; credentials are checked separately.
  if (url.origin !== HUGGING_FACE_ORIGIN || url.username !== '' || url.password !== '') {
    throw runtimeError('refused a non-Hugging-Face model asset');
  }

  try {
    return decodeURIComponent(url.pathname);
  } catch {
    throw runtimeError('refused a malformed model asset path');
  }
}

/** The address of one model file at a given revision. */
function modelFileUrl(manifest: NativeModelManifest, revision: string, file: NativeModelFile): string {
  return `${HUGGING_FACE_ORIGIN}/${manifest.id}/resolve/${revision}/${file.path}`;
}

/** Classifies `<revision>/<file path>` inside one approved repository. */
function classifyRepositoryPath(manifest: NativeModelManifest, rest: string): ModelFileRequest | 'not-listed' {
  const slash = rest.indexOf('/');
  const revision = slash === -1 ? rest : rest.slice(0, slash);
  const filePath = slash === -1 ? '' : rest.slice(slash + 1);

  if (![manifest.revision, manifest.commit, DEFAULT_REVISION].includes(revision)) {
    throw runtimeError('refused a model asset outside its pinned revision');
  }

  if (filePath.split('/').some((segment) => UNSAFE_PATH_SEGMENTS.has(segment))) {
    throw runtimeError('refused a malformed model asset path');
  }

  const file = manifest.files.find((candidate) => candidate.path === filePath);
  if (!file) return 'not-listed';

  return revision === DEFAULT_REVISION
    ? { manifest, file, url: modelFileUrl(manifest, manifest.commit, file) }
    : { manifest, file };
}

/**
 * Classifies a model asset URL. A listed file returns its manifest entry. A
 * path inside an approved repo at its pinned revision that is not listed
 * (an optional file transformers.js probes) returns 'not-listed' and is
 * answered with a 404 without any network request. Anything else is refused.
 */
export function classifyModelRequest(
  input: string | URL,
  manifests: readonly NativeModelManifest[] = NATIVE_MODEL_MANIFESTS,
): ModelFileRequest | 'not-listed' {
  const path = huggingFacePath(input);

  for (const manifest of manifests) {
    const prefix = `/${manifest.id}/resolve/`;
    if (path.startsWith(prefix)) return classifyRepositoryPath(manifest, path.slice(prefix.length));
  }

  throw runtimeError('refused an asset outside the approved local model catalog');
}

/** Passes a response body through, failing it at the end unless size and SHA-256 match. */
export function verifiedModelResponse(response: Response, file: NativeModelFile): Response {
  if (!response.body) throw runtimeError(`model file ${file.path} had no body`);

  const hash = new StreamingSha256();
  let bytes = 0;
  const verifier = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;

      if (bytes > file.size) {
        controller.error(runtimeError(`model file ${file.path} is larger than its pinned size`));
        return;
      }

      hash.update(chunk);
      controller.enqueue(chunk);
    },
    flush(controller) {
      if (bytes !== file.size) {
        controller.error(runtimeError(`model file ${file.path} has ${bytes} bytes; ${file.size} are pinned`));
      } else if (hash.digestHex() !== file.sha256) {
        controller.error(runtimeError(`model file ${file.path} does not match its pinned SHA-256`));
      }
    },
  });
  const headers = new Headers(response.headers);
  // The body is re-streamed; a transfer encoding must not claim otherwise.
  headers.delete('content-encoding');
  return new Response(response.body.pipeThrough(verifier), {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/** Looks a URL up in transformers.js's model cache. */
export type CachedModelLookup = (url: string) => Promise<Response | undefined>;

type ModelFetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** How long Hugging Face may take to start answering before a download fails. */
export const MODEL_HEADERS_TIMEOUT_MS = 30_000;

/**
 * A dead or filtered connection would otherwise hang forever, and the GPU
 * worker runs one job at a time, so every later question would wait behind
 * it. Only the wait for the response headers is bounded: a large download
 * that has started keeps streaming.
 */
async function fetchWithHeadersTimeout(
  fetcher: ModelFetcher,
  request: { url: string; init: RequestInit | undefined },
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const outer = request.init?.signal ?? null;
  // The outer signal still has to cancel the body after the headers timer is cleared.
  const signal = outer ? AbortSignal.any([outer, controller.signal]) : controller.signal;

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetcher(request.url, { ...request.init, signal });
  } catch (error) {
    if (timedOut) {
      throw runtimeError(
        `huggingface.co did not answer within ${Math.round(timeoutMs / MS_PER_SECOND)} s. Check the network, then try again.`,
      );
    }

    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** A copy cached at the pinned revision or commit answers a `main` probe without the network. */
async function cachedModelFile(
  { manifest, file, url }: ModelFileRequest,
  cached: CachedModelLookup | undefined,
): Promise<Response | null> {
  if (!url || !cached) return null;

  for (const candidate of [modelFileUrl(manifest, manifest.revision, file), url]) {
    const hit = await cached(candidate);
    if (hit?.body) return verifiedModelResponse(hit, file);
  }

  return null;
}

export type VerifyingModelFetchOptions = {
  manifests?: readonly NativeModelManifest[];
  cached?: CachedModelLookup;
  headersTimeoutMs?: number;
};

/** The fetch transformers.js uses for every browser-local model asset. */
export function verifyingModelFetch(fetcher: ModelFetcher, options: VerifyingModelFetchOptions = {}) {
  const { manifests = NATIVE_MODEL_MANIFESTS, headersTimeoutMs = MODEL_HEADERS_TIMEOUT_MS } = options;

  return async (input: string | URL, init?: unknown): Promise<Response> => {
    const request = classifyModelRequest(input, manifests);

    if (request === 'not-listed') {
      return new Response(null, {
        status: HTTP_STATUS.notFound,
        statusText: 'Not listed in the pinned model manifest',
      });
    }

    const cachedCopy = await cachedModelFile(request, options.cached);
    if (cachedCopy) return cachedCopy;

    const response = await fetchWithHeadersTimeout(
      fetcher,
      { url: request.url ?? String(input), init: init as RequestInit | undefined },
      headersTimeoutMs,
    );
    // 206 answers transformers.js's one-byte size probe (`Range: bytes=0-0`), which it never caches or loads.
    if (response.status !== HTTP_STATUS.ok) return response;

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

/** The manifest file a cache entry holds, or null for anything else in the shared cache. */
function cachedManifestFile(url: string, manifest: NativeModelManifest): NativeModelFile | null {
  try {
    const request = classifyModelRequest(url, [manifest]);
    return request === 'not-listed' ? null : request.file;
  } catch {
    return null;
  }
}

async function matchesPinnedFile(response: Response | undefined, file: NativeModelFile): Promise<boolean> {
  if (!response?.body) return false;

  const hash = new StreamingSha256();
  const reader = response.body.getReader();
  let bytes = 0;

  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    bytes += chunk.value.byteLength;
    if (bytes > file.size) return false;

    hash.update(chunk.value);
  }

  return bytes === file.size && hash.digestHex() === file.sha256;
}

/** The model files' cache, and the one that remembers which files were already checked. */
export type ModelFileCaches = { assets: CacheLike; verified: CacheLike | null };

/**
 * Files cached before verification existed were never checked. This hashes
 * each cached file of one model once (remembering the result in its own cache
 * bucket) and deletes any entry that does not match, so it is downloaded again
 * through the verifying fetch.
 */
export async function verifyCachedModelFiles(
  manifest: NativeModelManifest,
  { assets, verified }: ModelFileCaches,
  onFile?: (file: NativeModelFile) => void,
): Promise<CachedVerificationResult> {
  const result: CachedVerificationResult = { verified: 0, removed: 0 };

  for (const entry of await assets.keys()) {
    const file = cachedManifestFile(entry.url, manifest);
    if (!file) continue;

    const remembered = await verified?.match(entry.url);
    if (remembered && (await remembered.text()) === file.sha256) continue;

    onFile?.(file);

    if (await matchesPinnedFile(await assets.match(entry), file)) {
      result.verified += 1;
      await verified?.put?.(entry.url, new Response(file.sha256));
    } else {
      result.removed += 1;
      await assets.delete(entry);
    }
  }

  return result;
}
