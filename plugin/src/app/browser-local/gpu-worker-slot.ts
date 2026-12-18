import { startGpuWorker } from '../../engine/gpu/index.ts';
import type { GpuWorkerClient } from '../../engine/gpu/index.ts';
import { createLogger } from '../../shared/logger.ts';

const nativeLog = createLogger('native');

/** The one GPU worker that chat, speech and note search share; started when first needed. */
export class GpuWorkerSlot {
  #worker: GpuWorkerClient | null = null;

  readonly get = (): GpuWorkerClient => (this.#worker ??= startGpuWorker());

  /** The next use starts a fresh worker. */
  reset(reason: string): void {
    this.dispose();
    nativeLog.warn('gpu:worker-reset', { reason });
  }

  /**
   * A model's GPU memory is back once it is released, but the worker's WebAssembly
   * memory never shrinks, so only ending an idle worker frees that.
   */
  releaseIdle(emptied: unknown): void {
    if (this.#worker !== null && this.#worker === emptied && this.#worker.isIdle) this.dispose();
  }

  dispose(): void {
    const worker = this.#worker;
    this.#worker = null;
    worker?.dispose();
  }
}
