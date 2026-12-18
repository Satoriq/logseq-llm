import type { NativeChatGeneration, NativeModelProgress } from '../gpu/native-huggingface-runtime.ts';
import { createLogger } from '../../shared/logger.ts';

const GENERATION_HEARTBEAT_MS = 5_000;

const nativeLog = createLogger('native');

/** Counts and timings only: note and model text never reach the console. */
export function nativeDebug(stage: string, fields: Record<string, unknown> = {}): void {
  nativeLog.info(stage, fields);
}

/** Logs one generation's progress, and a heartbeat while the worker is silent. */
export class GenerationLog {
  readonly #startedAt: number;
  readonly #heartbeat: ReturnType<typeof setInterval>;
  #tokens = 0;
  #lastStatus = '';

  constructor(startedAt: number) {
    this.#startedAt = startedAt;
    this.#heartbeat = setInterval(
      () => nativeDebug('generation:waiting', { elapsedMs: this.#elapsedMs(), tokens: this.#tokens }),
      GENERATION_HEARTBEAT_MS,
    );
  }

  progress(progress: NativeModelProgress): void {
    this.#tokens = progress.tokens ?? this.#tokens;
    if (progress.status === this.#lastStatus && progress.status !== 'generation:token') return;

    this.#lastStatus = progress.status;
    if (!progress.status.startsWith('generation:')) return;

    nativeDebug(progress.status, {
      tokens: this.#tokens,
      elapsedMs: progress.elapsedMs ?? this.#elapsedMs(),
      ...(progress.detail === undefined ? {} : { detail: progress.detail }),
    });
  }

  complete(generated: NativeChatGeneration): void {
    nativeDebug('generation:complete', {
      elapsedMs: this.#elapsedMs(),
      tokens: this.#tokens,
      textChars: generated.text.length,
      toolCalls: generated.toolCalls.length,
      truncated: generated.truncated === true,
    });
  }

  stop(): void {
    clearInterval(this.#heartbeat);
  }

  #elapsedMs(): number {
    return Date.now() - this.#startedAt;
  }
}
