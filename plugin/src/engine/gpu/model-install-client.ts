import type { ModelInstallProgress, ModelInstallReply, ModelInstallRequest } from './model-install.ts';

/** The parts of a dedicated Worker the installer uses (a fake in tests). */
export interface ModelInstallWorkerLike {
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'error', listener: (event: { message?: string }) => void): void;
  postMessage(message: ModelInstallRequest): void;
  terminate(): void;
}

/** Starts downloads in the install worker; one worker serves every download. */
export class ModelInstaller {
  readonly #create: () => ModelInstallWorkerLike;
  #worker: ModelInstallWorkerLike | null = null;
  #nextId = 1;
  #pending = new Map<
    number,
    { resolve: () => void; reject: (error: Error) => void; progress?: (progress: ModelInstallProgress) => void }
  >();

  constructor(create: () => ModelInstallWorkerLike) {
    this.#create = create;
  }

  install(model: string, onProgress?: (progress: ModelInstallProgress) => void, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new Error('Download cancelled.'));

    const worker = this.#ensureWorker();
    const id = this.#nextId++;
    return new Promise<void>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject, ...(onProgress ? { progress: onProgress } : {}) });
      signal?.addEventListener('abort', () => worker.postMessage({ id: this.#nextId++, type: 'cancel', target: id }), {
        once: true,
      });
      worker.postMessage({ id, type: 'install', model });
    });
  }

  #ensureWorker(): ModelInstallWorkerLike {
    if (this.#worker) return this.#worker;

    const worker = this.#create();
    worker.addEventListener('message', (event) => this.#handleReply(event.data as ModelInstallReply));
    worker.addEventListener('error', (event) =>
      this.#rejectAll(
        new Error(
          event.message ? `The model download worker failed: ${event.message}` : 'The model download worker failed.',
        ),
      ),
    );
    this.#worker = worker;
    return worker;
  }

  #handleReply(reply: ModelInstallReply): void {
    const pending = this.#pending.get(reply?.id);
    if (!pending) return;

    if (reply.type === 'progress') {
      pending.progress?.(reply.progress);
      return;
    }

    this.#pending.delete(reply.id);
    if (reply.type === 'done') pending.resolve();
    else pending.reject(new Error(reply.message));
  }

  #rejectAll(error: Error): void {
    const worker = this.#worker;
    this.#worker = null;
    worker?.terminate();
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const entry of pending) entry.reject(error);
  }
}

export function startModelInstaller(): ModelInstaller {
  return new ModelInstaller(
    () =>
      new Worker(new URL('./model-install-worker.ts', import.meta.url), {
        type: 'module',
      }) as unknown as ModelInstallWorkerLike,
  );
}
