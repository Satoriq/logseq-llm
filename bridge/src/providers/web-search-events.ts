import type { TurnRequest } from './provider-types.ts';

/** One tracker per turn. Providers can repeat a start or replay an old result. */
export class WebSearchEvents {
  readonly #active = new Set<string>();
  readonly #emit: TurnRequest['emit'];

  constructor(emit: TurnRequest['emit']) {
    this.#emit = emit;
  }

  start(callId: string, label: string, onStart?: () => void): void {
    if (this.#active.has(callId)) return;

    this.#active.add(callId);
    onStart?.();
    this.#emit({ type: 'tool.start', callId, name: 'web_search', label });
  }

  finish(callId: string, ok: boolean, summary: string): void {
    if (this.#active.delete(callId)) this.#emit({ type: 'tool.end', callId, ok, summary });
  }
}
