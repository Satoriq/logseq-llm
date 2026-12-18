import type { ProviderEvent, TurnRequest } from './provider-types.ts';

type ModelStart = Omit<Extract<ProviderEvent, { type: 'model.start' }>, 'type' | 'callId' | 'operation'>;
type ModelEnd = Omit<Extract<ProviderEvent, { type: 'model.end' }>, 'type' | 'callId'>;

/** Reports one call of a model to the turn's trace: its start, first token and end, each at most once. */
export class ModelCallReporter {
  readonly #callId: string;
  readonly #emit: TurnRequest['emit'];
  #sawFirstToken = false;
  #hasEnded = false;

  /** `round` counts from 0: each round of tool results is a new call. */
  constructor(emit: TurnRequest['emit'], round = 0) {
    this.#callId = `chat-${round + 1}`;
    this.#emit = emit;
  }

  start(details: ModelStart): void {
    this.#emit({ type: 'model.start', callId: this.#callId, operation: 'chat', ...details });
  }

  firstToken(): void {
    if (this.#sawFirstToken) return;

    this.#sawFirstToken = true;
    this.#emit({ type: 'model.first_token', callId: this.#callId });
  }

  end(result: ModelEnd): void {
    if (this.#hasEnded) return;

    this.#hasEnded = true;
    this.#emit({ type: 'model.end', callId: this.#callId, ...result });
  }
}
