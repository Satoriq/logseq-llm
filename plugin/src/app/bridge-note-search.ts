import { errorMessage } from '../../../core/src/shared/errors.ts';
import type { PanelDeps } from '../panel/panel-shell/types.ts';
import { log } from '../shared/logger.ts';
import type { SendInput } from '../transport/bridge-client/index.ts';
import { bridgeGraphName } from './bridge-privacy-sync.ts';
import type { GraphNoteIndex, NoteIndex } from './browser-local/note-index.ts';
import { activeGraphName } from './logseq-host.ts';

export type NoteRef = { uuid: string; ordinal: number };

type SearchRequest = Parameters<NonNullable<PanelDeps['searchNotes']>>[0];

/** The privacy view a provider's results are for. Unknown providers count as cloud: the stricter view. */
export function providerLocality(provider: string): 'local' | 'cloud' {
  return provider === 'ollama' ? 'local' : 'cloud';
}

/**
 * Note search for Bridge models. The Bridge keeps no note index, so this
 * panel's browser index answers, with block refs only: the Bridge re-reads
 * them through the model's privacy view.
 */
export class BridgeNoteSearch {
  readonly #noteIndex: NoteIndex;
  readonly #syncPrivacy: () => Promise<void>;

  constructor(noteIndex: NoteIndex, syncPrivacy: () => Promise<void>) {
    this.#noteIndex = noteIndex;
    this.#syncPrivacy = syncPrivacy;
  }

  /** True when this window shows the graph the Bridge reads; a second Logseq window may not. */
  async showsGraph(bridgeGraph: string): Promise<boolean> {
    const current = await activeGraphName();
    return current !== null && bridgeGraphName(current) === bridgeGraph;
  }

  /** Answers a Bridge model's search_knowledge call, for the graph the Bridge reads, with looser matches. */
  async search({ query, locality, graph }: SearchRequest): Promise<NoteRef[]> {
    if (!(await this.showsGraph(graph))) {
      throw new Error('Logseq shows a different graph than the Bridge reads, so the note index was not searched.');
    }

    const index = await this.#builtIndex();

    if (!index) {
      throw new Error('This graph has no note index yet. The user can build it in Settings → Note search.');
    }

    return index.rag.searchRefs(query, { locality, purpose: 'requested' });
  }

  /** What the note index finds for each @ai question, for the Bridge model that answers it. */
  async findForNotes(
    notes: readonly { uuid: string; text: string }[],
    locality: 'local' | 'cloud',
  ): Promise<Record<string, NoteRef[]>> {
    const found: Record<string, NoteRef[]> = {};

    try {
      const index = await this.#builtIndex();
      if (!index) return found;

      for (const note of notes) {
        // The note itself is read anyway; the rest is what the question is about.
        const refs = await index.rag.searchRefs(note.text, { locality, purpose: 'automatic' });
        const others = refs.filter((ref) => ref.uuid.toLowerCase() !== note.uuid);
        if (others.length > 0) found[note.uuid] = others;
      }
    } catch (error) {
      log.warn('the note index could not search for @ai', error);
    }

    return found;
  }

  /**
   * Bridge chats use the native index: the panel sends references to the
   * clearly related blocks (never note text) and the Bridge re-renders them through its own privacy
   * view and banned-words review. Without a native index nothing is added and
   * the Bridge behaves as before. If the index exists but retrieval fails, an
   * empty list still tells the Bridge not to fall back to retrieval of its own.
   */
  readonly prepareSend = async (input: SendInput): Promise<SendInput> => {
    try {
      await this.#syncPrivacy();
    } catch (error) {
      const reason = errorMessage(error, 'unknown error');
      throw new Error(`Not sent: the Bridge didn't receive your privacy lists (${reason}).`, { cause: error });
    }

    if (input.retrieved !== undefined || input.text.trim() === '') return input;

    const index = await this.#builtIndex().catch(() => null);
    if (!index) return input;

    try {
      const locality = providerLocality(input.provider);
      return { ...input, retrieved: await index.rag.searchRefs(input.text, { locality, purpose: 'automatic' }) };
    } catch (error) {
      log.warn('native retrieval for a Bridge chat failed', error);
      return { ...input, retrieved: [] };
    }
  };

  async #builtIndex(): Promise<GraphNoteIndex | null> {
    const index = await this.#noteIndex.forActiveGraph();
    return (await index.rag.hasIndex()) ? index : null;
  }
}
