/** A completed reply is stored immediately. This catches a dropped Electron event stream. */
const LIVE_RECOVERY_MS = 1_500;

/**
 * The normal SSE stream paints each token. Electron can occasionally drop a long local stream;
 * the stored chat is the source of truth, so a running reply is compared with it now and then.
 */
export class LiveRecovery {
  readonly #compare: () => Promise<void>;
  #timer: ReturnType<typeof setInterval> | undefined;
  #isComparing = false;

  constructor(compare: () => Promise<void>) {
    this.#compare = compare;
  }

  start(): void {
    this.#timer ??= setInterval(() => void this.#tick(), LIVE_RECOVERY_MS);
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    this.#isComparing = false;
  }

  async #tick(): Promise<void> {
    if (this.#isComparing) return;

    this.#isComparing = true;

    try {
      await this.#compare();
    } catch {
      // The SSE/long-poll path already owns connection errors and retries.
    } finally {
      this.#isComparing = false;
    }
  }
}
