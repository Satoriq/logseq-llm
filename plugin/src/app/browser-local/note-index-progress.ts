import type { NativeRagBuildProgress } from '../../engine/native-rag.ts';
import type { ModelStatusBoard } from './model-status.ts';

/** Reports an index run at most once a second, and remembers what it covered. */
export class NoteIndexProgress {
  readonly #status: ModelStatusBoard;
  #pages = 0;
  #chunks = 0;

  constructor(status: ModelStatusBoard) {
    this.#status = status;
  }

  reset(): void {
    this.#pages = 0;
    this.#chunks = 0;
  }

  summary(): string {
    return `Complete · ${this.#pages} pages scanned · ${this.#chunks} note chunks indexed.`;
  }

  report(progress: NativeRagBuildProgress): void {
    if (progress.phase === 'saving') {
      this.#status.set('rag', {
        state: 'working',
        phase: 'index',
        detail: `Saving local RAG index · ${progress.totalPages} pages checked`,
      });
      return;
    }

    this.#pages = progress.totalPages;
    this.#chunks = progress.chunks;
    const reused = progress.reused > 0 ? ` · ${progress.reused} unchanged` : '';
    const pending = progress.chunks - progress.reused;
    const embedding = pending ? ` · ${progress.embedded}/${pending} chunks embedded` : '';
    this.#status.updateProgress('rag', {
      state: 'working',
      phase: 'index',
      detail: `Pages scanned: ${progress.scanned}/${progress.totalPages} · ${progress.pages} indexed${embedding}${reused}. Progress saves automatically.`,
    });
  }
}
