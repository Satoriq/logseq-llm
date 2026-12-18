import { classifyModelRequest, MODEL_HEADERS_TIMEOUT_MS, verifiedModelResponse } from './native-model-fetch.ts';
import type { CacheLike } from './native-model-fetch.ts';
import { NATIVE_MODEL_MANIFESTS } from './native-model-manifests.ts';
import type { NativeModelFile, NativeModelManifest } from './native-model-manifests.ts';
import { MS_PER_SECOND } from '../../../../core/src/shared/units.ts';
import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';

/**
 * Installing a browser-local model = downloading every file in its pinned
 * manifest into transformers.js's own cache, each one checked against its
 * pinned size and SHA-256 while it streams. A file that fails the check is
 * never stored. Nothing is loaded on the GPU; a chat loads the model later
 * from the cache, offline.
 */

export function modelManifest(
  modelId: string,
  manifests: readonly NativeModelManifest[] = NATIVE_MODEL_MANIFESTS,
): NativeModelManifest | undefined {
  return manifests.find((manifest) => manifest.id === modelId);
}

export function manifestBytes(manifest: NativeModelManifest): number {
  return manifest.files.reduce((sum, file) => sum + file.size, 0);
}

/** The key transformers.js looks up for this file (`resolve/<revision>/<path>`), so a load finds it. */
export function modelCacheUrl(manifest: NativeModelManifest, file: NativeModelFile): string {
  return `https://huggingface.co/${manifest.id}/resolve/${encodeURIComponent(manifest.revision)}/${file.path}`;
}

/** The pinned commit, so the server can't answer with another revision's bytes. */
function commitUrl(manifest: NativeModelManifest, file: NativeModelFile): string {
  return `https://huggingface.co/${manifest.id}/resolve/${manifest.commit}/${file.path}`;
}

/**
 * Weights, config and tokenizer: without them a model can't load. The small
 * template and processor files are optional to transformers.js (the chat
 * template is also in tokenizer_config.json), so a model downloaded on first
 * use may lack them and still work offline. The installer fetches them anyway.
 * A voice model needs every listed file: the mic never downloads.
 */
function isRequiredFile(manifest: NativeModelManifest, file: NativeModelFile): boolean {
  return (
    manifest.everyFileRequired === true ||
    file.path.startsWith('onnx/') ||
    file.path === 'config.json' ||
    file.path === 'tokenizer.json' ||
    file.path === 'tokenizer_config.json'
  );
}

export type ModelInstallState = {
  files: number;
  total: number;
  bytes: number;
  totalBytes: number;
  missingRequired: number;
};

/** Which listed files are cached, under any revision transformers.js may have used. */
async function cachedPaths(manifest: NativeModelManifest, cache: Pick<CacheLike, 'keys'>): Promise<Set<string>> {
  const present = new Set<string>();

  for (const entry of await cache.keys()) {
    try {
      const request = classifyModelRequest(entry.url, [manifest]);
      if (request !== 'not-listed') present.add(request.file.path);
    } catch {
      // Another model's file, or a revision outside the pin: not this model's.
    }
  }

  return present;
}

export async function modelInstallState(
  manifest: NativeModelManifest,
  cache: Pick<CacheLike, 'keys'>,
): Promise<ModelInstallState> {
  const present = await cachedPaths(manifest, cache);
  const have = manifest.files.filter((file) => present.has(file.path));
  const missingRequired = manifest.files.filter(
    (file) => isRequiredFile(manifest, file) && !present.has(file.path),
  ).length;
  return {
    files: have.length,
    total: manifest.files.length,
    bytes: have.reduce((sum, file) => sum + file.size, 0),
    totalBytes: manifestBytes(manifest),
    missingRequired,
  };
}

export const isInstalled = (state: ModelInstallState): boolean => state.missingRequired === 0;

export type ModelInstallProgress = { bytes: number; totalBytes: number; file: string };

export type ModelInstallOptions = {
  cache: Pick<CacheLike, 'keys'> & { put(request: string, response: Response): Promise<void> };
  /** Remembers verified files, so loading the model doesn't hash them again. */
  verified?: { put(request: string, response: Response): Promise<void> } | null;
  fetcher: (url: string, init: RequestInit) => Promise<Response>;
  onProgress?: (progress: ModelInstallProgress) => void;
  signal?: AbortSignal;
  headersTimeoutMs?: number;
};

function downloadError(message: string): Error {
  return new Error(`Model download: ${message}`);
}

/** Aborts with the user's reason on Stop, or with a clear message when the server never answers. */
class DownloadAbort {
  readonly #controller = new AbortController();
  readonly #outer: AbortSignal | undefined;
  readonly #timer: ReturnType<typeof setTimeout>;
  readonly #onOuterAbort = (): void => this.#controller.abort(this.#outer?.reason);

  constructor(outer: AbortSignal | undefined, timeoutMs: number) {
    this.#outer = outer;
    outer?.addEventListener('abort', this.#onOuterAbort, { once: true });
    this.#timer = setTimeout(
      () =>
        this.#controller.abort(
          downloadError(
            `huggingface.co did not answer within ${Math.round(timeoutMs / MS_PER_SECOND)} s. Check the network, then try again.`,
          ),
        ),
      timeoutMs,
    );
  }

  get signal(): AbortSignal {
    return this.#controller.signal;
  }

  /** Only the wait for the headers is timed; a download that has started keeps going. */
  answered(): void {
    clearTimeout(this.#timer);
  }

  dispose(): void {
    this.answered();
    this.#outer?.removeEventListener('abort', this.#onOuterAbort);
  }
}

async function requestFile(url: string, options: ModelInstallOptions, abort: DownloadAbort): Promise<Response> {
  try {
    return await options.fetcher(url, { signal: abort.signal });
  } catch (error) {
    if (abort.signal.reason instanceof Error) throw abort.signal.reason;

    throw error;
  } finally {
    abort.answered();
  }
}

function countedBody(body: ReadableStream<Uint8Array>, onBytes: (bytes: number) => void): ReadableStream<Uint8Array> {
  let bytes = 0;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, stream) {
        bytes += chunk.byteLength;
        onBytes(bytes);
        stream.enqueue(chunk);
      },
    }),
  );
}

type FileDownload = { manifest: NativeModelManifest; file: NativeModelFile; onBytes: (bytes: number) => void };

async function downloadFile({ manifest, file, onBytes }: FileDownload, options: ModelInstallOptions): Promise<void> {
  const abort = new DownloadAbort(options.signal, options.headersTimeoutMs ?? MODEL_HEADERS_TIMEOUT_MS);

  try {
    const response = await requestFile(commitUrl(manifest, file), options, abort);
    if (response.status !== HTTP_STATUS.ok) throw downloadError(`${file.path} answered HTTP ${response.status}`);

    const checked = verifiedModelResponse(response, file);
    if (!checked.body) throw downloadError(`${file.path} answered without a body`);

    const url = modelCacheUrl(manifest, file);
    // A size or SHA-256 mismatch errors the stream at its end, so put() rejects and nothing is kept.
    await options.cache.put(
      url,
      new Response(countedBody(checked.body, onBytes), { status: HTTP_STATUS.ok, headers: checked.headers }),
    );
    await options.verified?.put(url, new Response(file.sha256));
  } finally {
    abort.dispose();
  }
}

/** Downloads the missing files, one at a time. Already cached files are kept. */
export async function installModel(manifest: NativeModelManifest, options: ModelInstallOptions): Promise<void> {
  const present = await cachedPaths(manifest, options.cache);
  const totalBytes = manifestBytes(manifest);
  let stored = manifest.files.filter((file) => present.has(file.path)).reduce((sum, file) => sum + file.size, 0);

  for (const file of manifest.files) {
    if (present.has(file.path)) continue;

    options.signal?.throwIfAborted();
    const start = stored;
    const onBytes = (bytes: number): void =>
      options.onProgress?.({ bytes: start + bytes, totalBytes, file: file.path });
    await downloadFile({ manifest, file, onBytes }, options);
    stored = start + file.size;
  }

  options.onProgress?.({ bytes: totalBytes, totalBytes, file: '' });
}

/** Deletes every cached file of this model (any revision) and what was remembered about it. */
export async function removeModel(
  manifest: NativeModelManifest,
  cache: Pick<CacheLike, 'keys' | 'delete'>,
  verified?: Pick<CacheLike, 'keys' | 'delete'> | null,
): Promise<number> {
  const prefix = `/${manifest.id}/resolve/`;

  const belongsToModel = (raw: string): boolean => {
    try {
      const url = new URL(raw);
      return (
        url.protocol === 'https:' &&
        url.hostname === 'huggingface.co' &&
        decodeURIComponent(url.pathname).startsWith(prefix)
      );
    } catch {
      return false;
    }
  };

  let removed = 0;
  for (const entry of await cache.keys()) if (belongsToModel(entry.url) && (await cache.delete(entry))) removed += 1;
  if (verified) for (const entry of await verified.keys()) if (belongsToModel(entry.url)) await verified.delete(entry);

  return removed;
}

// ---------- the worker protocol ----------

export type ModelInstallRequest =
  { id: number; type: 'install'; model: string } | { id: number; type: 'cancel'; target: number };
export type ModelInstallReply =
  | { id: number; type: 'progress'; progress: ModelInstallProgress }
  | { id: number; type: 'done' }
  | { id: number; type: 'error'; message: string };
