import { NATIVE_AI_MENTION_RE, NATIVE_AI_QUIET_MS } from '../engine/native-ai-automation.ts';

/**
 * @ai through a Bridge model (Claude, Codex, Ollama…): the panel tells the
 * Bridge which blocks mention @ai, by id only, and the Bridge reads them
 * itself through its own privacy filter (so a note only local models may
 * read gets no cloud answer). A block you are still typing in waits, so a
 * half-written question is never sent.
 */
export type BridgeAiRelayOptions = {
  /** Sends ids to the Bridge (after syncing privacy lists). The text is for the panel's own note search. */
  send: (notes: { uuid: string; text: string }[]) => Promise<void>;
  /** The block being edited, if any. */
  editingBlock: () => Promise<string | null>;
  quietMs?: number;
  onError?: (error: unknown) => void;
};

export class BridgeAiRelay {
  readonly #options: BridgeAiRelayOptions;
  /** Block id → its latest text. */
  readonly #waiting = new Map<string, string>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #stopped = false;

  constructor(options: BridgeAiRelayOptions) {
    this.#options = options;
  }

  /** Changed blocks with their text; only those mentioning @ai are kept. */
  noteChanged(blocks: readonly { uuid?: unknown; text?: unknown }[]): void {
    if (this.#stopped) return;

    for (const block of blocks) {
      if (
        typeof block.uuid === 'string' &&
        block.uuid !== '' &&
        typeof block.text === 'string' &&
        NATIVE_AI_MENTION_RE.test(block.text)
      ) {
        this.#waiting.set(block.uuid.toLowerCase(), block.text);
      }
    }

    if (this.#waiting.size > 0) this.#scheduleSend();
  }

  stop(): void {
    this.#stopped = true;
    clearTimeout(this.#timer);
    this.#waiting.clear();
  }

  #scheduleSend(): void {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#sendReadyNotes(), this.#options.quietMs ?? NATIVE_AI_QUIET_MS);
  }

  async #sendReadyNotes(): Promise<void> {
    if (this.#stopped) return;

    const editing = (await this.#options.editingBlock().catch(() => null))?.toLowerCase() ?? null;
    const ready = [...this.#waiting].filter(([uuid]) => uuid !== editing).map(([uuid, text]) => ({ uuid, text }));
    for (const note of ready) this.#waiting.delete(note.uuid);
    if (ready.length > 0) await this.#options.send(ready).catch((error: unknown) => this.#options.onError?.(error));
    if (this.#waiting.size > 0 && !this.#stopped) this.#scheduleSend();
  }
}
