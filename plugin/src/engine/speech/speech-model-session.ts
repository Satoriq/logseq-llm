/**
 * Keeps the voice model on the GPU only as long as the settings say: the mic
 * loads it (while you are still speaking), each transcript or cancelled
 * recording starts a timer, and when it runs out without another dictation
 * the worker releases the model. The files stay in the cache, so the next
 * load reads them from disk instead of downloading.
 */

/** The GPU worker calls this session needs (a GpuWorkerClient satisfies it). */
export type SpeechWorker = {
  prepareSpeechModel(model: string): Promise<void>;
  transcribeSpeech(model: string, samples: Float32Array): Promise<string>;
  /** True when the worker is left holding no model at all. */
  releaseSpeechModel(): Promise<boolean>;
};

export type SpeechTimers = {
  set(callback: () => void, delayMs: number): unknown;
  clear(handle: unknown): void;
};

export type SpeechModelSessionOptions = {
  /** The current worker; a restarted worker is a different object and starts unloaded. */
  worker: () => SpeechWorker;
  /** The voice model's id, read at each dictation, so a changed setting applies to the next one. */
  model: () => string;
  /**
   * How long the model stays loaded after a dictation, read each time: 0
   * releases it at once, null keeps it until another model needs the GPU.
   */
  releaseDelayMs?: () => number | null;
  timers?: SpeechTimers;
  onReleaseError?: (error: unknown) => void;
  /** A release left the worker holding no model: ending the worker gives back the rest of its memory. */
  onWorkerEmpty?: (worker: SpeechWorker) => void;
};

/** Long enough for a few dictations in a row; short enough to give the memory back soon. */
export const DEFAULT_SPEECH_RELEASE_DELAY_MS = 60_000;

const BROWSER_TIMERS: SpeechTimers = {
  set: (callback, delayMs) => setTimeout(callback, delayMs),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class SpeechModelSession {
  readonly #options: SpeechModelSessionOptions;
  readonly #timers: SpeechTimers;
  #idleTimer: unknown = null;
  /** The worker the model was loaded on, while it is believed loaded. */
  #loadedOn: SpeechWorker | null = null;

  constructor(options: SpeechModelSessionOptions) {
    this.#options = options;
    this.#timers = options.timers ?? BROWSER_TIMERS;
  }

  /** Starts loading the model; the idle timer waits until this dictation ends. */
  async prepare(): Promise<void> {
    this.#cancelIdleRelease();
    const worker = this.#options.worker();
    await worker.prepareSpeechModel(this.#options.model());
    this.#loadedOn = worker;
  }

  async transcribe(samples: Float32Array): Promise<string> {
    this.#cancelIdleRelease();
    const worker = this.#options.worker();

    try {
      const text = await worker.transcribeSpeech(this.#options.model(), samples);
      this.#loadedOn = worker;
      return text;
    } finally {
      this.scheduleRelease();
    }
  }

  /** A dictation ended (or was dropped): release the model unless another starts in time. */
  scheduleRelease(): void {
    this.#cancelIdleRelease();
    const delayMs = this.#options.releaseDelayMs ? this.#options.releaseDelayMs() : DEFAULT_SPEECH_RELEASE_DELAY_MS;
    if (delayMs === null) return;

    this.#idleTimer = this.#timers.set(() => void this.release(), delayMs);
  }

  async release(): Promise<void> {
    this.#cancelIdleRelease();
    const worker = this.#loadedOn;
    this.#loadedOn = null;
    if (worker === null || worker !== this.#options.worker()) return;

    try {
      if (await worker.releaseSpeechModel()) this.#options.onWorkerEmpty?.(worker);
    } catch (error) {
      this.#options.onReleaseError?.(error);
    }
  }

  dispose(): void {
    this.#cancelIdleRelease();
    this.#loadedOn = null;
  }

  #cancelIdleRelease(): void {
    if (this.#idleTimer === null) return;

    this.#timers.clear(this.#idleTimer);
    this.#idleTimer = null;
  }
}
