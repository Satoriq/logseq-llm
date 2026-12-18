import { NATIVE_MODEL_VERIFICATION_CACHE } from './native-model-fetch.ts';
import { NATIVE_TRANSFORMERS_CACHE_KEY } from './native-huggingface-runtime.ts';
import { installModel, modelManifest } from './model-install.ts';
import type { ModelInstallReply } from './model-install.ts';
import { MAX_ERROR_TEXT_CHARS } from '../../../../core/src/shared/text-limits.ts';

/**
 * Model downloads run here, off the plugin frame and off the GPU worker: the
 * SHA-256 of a gigabyte never blocks Logseq, and a chat isn't queued behind a
 * download. It can fetch only the pinned files of a catalog model.
 */
type WorkerScope = {
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: ModelInstallReply): void;
};

const scope = globalThis as unknown as WorkerScope;
const running = new Map<number, AbortController>();
const PROGRESS_INTERVAL_MS = 250;

scope.addEventListener('message', (event) => {
  const request = event.data as { id?: unknown; type?: unknown; model?: unknown; target?: unknown } | null;
  if (!request || typeof request.id !== 'number') return;

  const id = request.id;

  if (request.type === 'cancel') {
    if (typeof request.target === 'number') running.get(request.target)?.abort(new Error('Download cancelled.'));

    return;
  }

  if (request.type !== 'install' || typeof request.model !== 'string') {
    scope.postMessage({ id, type: 'error', message: 'Unknown model download request.' });
    return;
  }

  const manifest = modelManifest(request.model);

  if (!manifest) {
    scope.postMessage({ id, type: 'error', message: 'This model is not in the pinned catalog.' });
    return;
  }

  const controller = new AbortController();
  running.set(id, controller);
  let lastPost = 0;

  void (async () => {
    try {
      const cache = await globalThis.caches.open(NATIVE_TRANSFORMERS_CACHE_KEY);
      const verified = await globalThis.caches.open(NATIVE_MODEL_VERIFICATION_CACHE).catch(() => null);
      await installModel(manifest, {
        cache,
        verified,
        fetcher: (url, init) => globalThis.fetch(url, init),
        signal: controller.signal,
        onProgress: (progress) => {
          const now = Date.now();
          if (now - lastPost < PROGRESS_INTERVAL_MS && progress.bytes < progress.totalBytes) return;

          lastPost = now;
          scope.postMessage({ id, type: 'progress', progress });
        },
      });
      scope.postMessage({ id, type: 'done' });
    } catch (error) {
      const message =
        error instanceof Error && error.message.trim() !== '' ? error.message.trim() : 'The download failed.';
      scope.postMessage({ id, type: 'error', message: message.slice(0, MAX_ERROR_TEXT_CHARS) });
    } finally {
      running.delete(id);
    }
  })();
});
