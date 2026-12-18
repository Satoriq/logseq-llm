/**
 * Turns Logseq DB change events into RAG bookkeeping without ever starting a
 * whole-graph rebuild. Changed blocks are collected only while an explicitly
 * built index exists. With an incremental `refresh` port, the collected blocks
 * are handed over once the user has been quiet for `quietMs` and is no longer
 * editing; without one, the scheduler only reports how many changed blocks the
 * index does not cover yet.
 */
export type NativeRagRefreshSchedulerOptions = {
  /** True only when an index was explicitly built for the active graph. */
  hasIndex: () => Promise<boolean>;
  /** How many changed blocks the index does not include yet (0 after a refresh). */
  onPending?: (count: number) => void;
  /** Incremental refresh of exactly these blocks. Absent means report-only. */
  refresh?: (blockUuids: readonly string[]) => Promise<void>;
  /** A refresh waits while the user is still typing in a block. */
  isEditing?: () => Promise<boolean>;
  quietMs?: number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  onError?: (error: unknown) => void;
};

const DEFAULT_QUIET_MS = 20_000;
const MAX_UUID_LENGTH = 64;

function validUuid(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.length <= MAX_UUID_LENGTH;
}

export class NativeRagRefreshScheduler {
  readonly #options: NativeRagRefreshSchedulerOptions;
  readonly #quietMs: number;
  readonly #setTimer: (callback: () => void, ms: number) => unknown;
  readonly #clearTimer: (handle: unknown) => void;
  readonly #pending = new Set<string>();
  #timer: unknown = null;
  #running = false;
  #stopped = false;

  constructor(options: NativeRagRefreshSchedulerOptions) {
    if (!options || typeof options.hasIndex !== 'function') {
      throw new Error('Native RAG refresh scheduling requires an index check.');
    }

    const quietMs = options.quietMs ?? DEFAULT_QUIET_MS;

    if (!Number.isSafeInteger(quietMs) || quietMs < 0) {
      throw new Error('Native RAG refresh quiet time must be a non-negative integer.');
    }

    this.#options = options;
    this.#quietMs = quietMs;
    this.#setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
    this.#clearTimer = options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  }

  get pendingCount(): number {
    return this.#pending.size;
  }

  /** Records changed blocks. Never embeds, reads the graph or rebuilds by itself. */
  noteChanged(uuids: readonly unknown[]): Promise<void> {
    if (this.#stopped) return Promise.resolve();

    const changed = [...new Set(uuids.filter(validUuid))];
    if (changed.length === 0) return Promise.resolve();

    return this.#options
      .hasIndex()
      .then((indexed) => {
        if (!indexed || this.#stopped) return;

        for (const uuid of changed) this.#pending.add(uuid);
        this.#options.onPending?.(this.#pending.size);
        this.#scheduleRefresh();
      })
      .catch((error) => this.#options.onError?.(error));
  }

  /** After an explicit full build, earlier changes are already included. */
  clear(): void {
    this.#pending.clear();
    this.#cancelTimer();
  }

  stop(): void {
    this.#stopped = true;
    this.clear();
  }

  #cancelTimer(): void {
    if (this.#timer !== null) this.#clearTimer(this.#timer);

    this.#timer = null;
  }

  #scheduleRefresh(): void {
    if (!this.#options.refresh || this.#stopped) return;

    this.#cancelTimer();
    this.#timer = this.#setTimer(() => {
      this.#timer = null;
      void this.#refreshPending();
    }, this.#quietMs);
  }

  async #refreshPending(): Promise<void> {
    const refresh = this.#options.refresh;
    if (!refresh || this.#stopped || this.#pending.size === 0) return;

    if (this.#running || (await this.#mustWaitForEditing())) {
      this.#scheduleRefresh();
      return;
    }

    if (this.#stopped) return;

    const refreshed = await this.#refreshBatch(refresh);
    // Changes that arrived during a successful refresh get their own pass.
    if (refreshed && this.#pending.size > 0 && this.#timer === null) this.#scheduleRefresh();
  }

  /** True while the user is typing, or when that could not be checked. */
  async #mustWaitForEditing(): Promise<boolean> {
    try {
      return (await this.#options.isEditing?.()) ?? false;
    } catch (error) {
      this.#options.onError?.(error);
      return true;
    }
  }

  /** Hands over the collected blocks; false when the refresh failed. */
  async #refreshBatch(refresh: (blockUuids: readonly string[]) => Promise<void>): Promise<boolean> {
    const batch = [...this.#pending];
    this.#pending.clear();
    this.#running = true;

    try {
      await refresh(batch);
      if (!this.#stopped) this.#options.onPending?.(this.#pending.size);

      return true;
    } catch (error) {
      // Keep the blocks for the next attempt, but do not retry in a loop:
      // the next DB change (or an explicit rebuild) schedules again.
      if (!this.#stopped) for (const uuid of batch) this.#pending.add(uuid);

      this.#options.onError?.(error);
      return false;
    } finally {
      this.#running = false;
    }
  }
}
