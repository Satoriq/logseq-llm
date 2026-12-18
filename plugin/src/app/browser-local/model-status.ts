import type { NativeModelProgress } from '../../engine/gpu/native-huggingface-runtime.ts';
import type { NativeModelStatus, NativeModelTaskStatus } from '../../settings/native-model-settings/index.ts';
import { CHAT_MODEL_STATUS, MODEL_PROGRESS_INTERVAL_MS, NOTE_INDEX_STATUS } from './browser-local-constants.ts';
import { modelProgressStatus } from './model-progress-text.ts';

type TaskKind = keyof NativeModelStatus;
type StatusListener = (status: NativeModelStatus) => void;

/** What the chat model and the note index are doing, as the settings page shows it. */
export class ModelStatusBoard {
  readonly #listeners = new Set<StatusListener>();
  readonly #shownAt = new Map<TaskKind, number>();
  readonly #pending = new Map<TaskKind, NativeModelTaskStatus>();
  readonly #timers = new Map<TaskKind, ReturnType<typeof setTimeout>>();
  #status: NativeModelStatus = {
    chat: { state: 'idle', phase: 'download', detail: CHAT_MODEL_STATUS.notLoaded },
    rag: { state: 'idle', phase: 'download', detail: NOTE_INDEX_STATUS.notBuilt },
  };

  get current(): NativeModelStatus {
    return this.#status;
  }

  subscribe(listener: StatusListener): () => void {
    this.#listeners.add(listener);
    listener(this.#status);
    return () => this.#listeners.delete(listener);
  }

  /** Shows a task's status at once; progress still waiting for its turn is dropped. */
  set(kind: TaskKind, task: NativeModelTaskStatus): void {
    clearTimeout(this.#timers.get(kind));
    this.#timers.delete(kind);
    this.#pending.delete(kind);
    this.#show(kind, task);
  }

  /**
   * A progress listener for one model. Transformers.js can emit dozens of byte
   * updates a second. Coalesce them into one stable line per second, retaining
   * the newest byte count.
   */
  progress(kind: TaskKind, model: string): (progress: NativeModelProgress) => void {
    return (progress) => this.updateProgress(kind, modelProgressStatus(model, progress));
  }

  /** Keep the latest count even if the next GPU batch takes several seconds. */
  updateProgress(kind: TaskKind, task: NativeModelTaskStatus): void {
    this.#pending.set(kind, task);
    const waitMs = MODEL_PROGRESS_INTERVAL_MS - (Date.now() - (this.#shownAt.get(kind) ?? 0));

    if (waitMs <= 0) {
      clearTimeout(this.#timers.get(kind));
      this.#flush(kind);
    } else if (!this.#timers.has(kind)) {
      this.#timers.set(
        kind,
        setTimeout(() => this.#flush(kind), waitMs),
      );
    }
  }

  #flush(kind: TaskKind): void {
    this.#timers.delete(kind);
    const task = this.#pending.get(kind);
    this.#pending.delete(kind);
    if (!task) return;

    this.#shownAt.set(kind, Date.now());
    this.#show(kind, task);
  }

  #show(kind: TaskKind, task: NativeModelTaskStatus): void {
    this.#status = { ...this.#status, [kind]: task };
    for (const listener of this.#listeners) listener(this.#status);
  }
}
