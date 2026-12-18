import type { PromptView } from '../contracts/prompt-view.ts';
import { toMilliseconds } from '../shared/units.ts';

const RETENTION = toMilliseconds({ minutes: 15 });
const MAX_CHARS = 8_000_000;
const MAX_RECEIPTS = 32;
type Entry = { chatId: string; view: PromptView; size: number; timer: ReturnType<typeof setTimeout> };

/** Panel-only volatile text, bounded independently of content-free traces and events. */
export class PromptReceipts {
  readonly #entries = new Map<string, Entry>();
  #size = 0;
  get(chatId: string, id: string) {
    const entry = this.#entries.get(id);
    return entry?.chatId === chatId ? entry.view : undefined;
  }
  save(chatId: string, id: string, view: PromptView) {
    this.#remove(id);
    const size = view.sections.reduce((sum, item) => sum + item.text.length, 0);
    if (size > MAX_CHARS) return;

    while (this.#size + size > MAX_CHARS || this.#entries.size >= MAX_RECEIPTS) {
      const oldest = this.#entries.keys().next().value;
      if (!oldest) break;

      this.#remove(oldest);
    }

    this.#size += size;
    const timer = setTimeout(() => this.#remove(id), RETENTION);
    if (typeof timer === 'object' && timer && 'unref' in timer && typeof timer.unref === 'function') timer.unref();

    this.#entries.set(id, { chatId, view, size, timer });
  }
  clear() {
    for (const id of this.#entries.keys()) this.#remove(id);
  }
  forget(chatId: string) {
    for (const [id, entry] of this.#entries) if (entry.chatId === chatId) this.#remove(id);
  }
  #remove(id: string) {
    const entry = this.#entries.get(id);
    if (!entry) return;

    clearTimeout(entry.timer);
    this.#size -= entry.size;
    this.#entries.delete(id);
  }
}
