import { createHash } from 'node:crypto';
import { RagChunker } from '../../../core/src/rag/rag-chunker.ts';
import type { RagSource } from '../../../core/src/rag/rag-chunker.ts';
import type { GraphPort } from '../../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo } from '../../../core/src/graph/graph-entities.ts';
import type { Locality } from '../chats/chat-store/index.ts';
import type { Policy } from '../policy/privacy-policy/index.ts';
import { EMPTY_NOTE_CONTEXT } from './note-sources-constants.ts';

const FIRST_SOURCE_MARKER = /^\[1\]/gmu;

export type { RagSource } from '../../../core/src/rag/rag-chunker.ts';

/** Blocks the panel's note index found: ids and fragment numbers, never text. */
export type NoteRef = { uuid: string; ordinal: number };

/** Live, privacy-filtered note text for one model, rendered from refs. */
export type NoteContext = {
  text: string;
  sources: RagSource[];
  /** The ids each source's text came from, its folded-in children included. */
  sentUuidsBySource: string[][];
  sentUuids: string[];
};

/** About 3,000 tokens of found notes per message or search, as before. */
export const NOTE_CONTEXT_CHARACTERS = 9_000;
/** The chunker never makes a useful piece smaller than this. */
const MIN_PIECE_CHARACTERS = 240;

const SOURCE_SEPARATOR = '\n\n';

export type NoteSourcesOptions = {
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  ensureGraph: () => Promise<void>;
  maxCharacters?: number;
};

/**
 * The Bridge keeps no note index of its own: the panel's browser index finds
 * blocks and sends their ids. This re-reads each one from Logseq now and
 * renders it through the privacy view of the model that will read it, so a
 * stale or hostile ref can never show a note that model may not see.
 */
export class NoteSources {
  readonly #options: NoteSourcesOptions;
  readonly #chunkers = new Map<Locality, RagChunker>();

  constructor(options: NoteSourcesOptions) {
    this.#options = options;
  }

  #chunker(locality: Locality): RagChunker {
    let chunker = this.#chunkers.get(locality);

    if (!chunker) {
      chunker = new RagChunker(
        {
          reader: this.#options.reader,
          policy: this.#options.policy,
          ensureGraph: this.#options.ensureGraph,
          propertyMode: 'values',
        },
        { locality, hash: (text) => createHash('sha256').update(text).digest('hex') },
      );
      this.#chunkers.set(locality, chunker);
    }

    return chunker;
  }

  /** A found block plus its direct children, read again so today's privacy rules win. */
  async #nodesFor(sourceUuid: string): Promise<GNode[]> {
    const sourceNodes = await this.#options.reader.byUuids([sourceUuid]);
    const selected = new Set(sourceNodes.map((node) => node.id));
    if (selected.size === 0) return [];

    const nodes = new Map<number, GNode>(sourceNodes.map((node) => [node.id, node]));

    for (const pageId of new Set(sourceNodes.flatMap((node) => (node.pageId === null ? [] : [node.pageId])))) {
      for (const node of await this.#options.reader.pageBlocksWithChains(pageId)) {
        if (selected.has(node.id) || (node.parentId !== null && selected.has(node.parentId))) nodes.set(node.id, node);
      }
    }

    return [...nodes.values()];
  }

  /** Renders refs in their order until the budget is full. Hidden or deleted blocks are skipped. */
  async render(refs: readonly NoteRef[], locality: Locality, signal?: AbortSignal): Promise<NoteContext> {
    if (refs.length === 0 || signal?.aborted) return EMPTY_NOTE_CONTEXT;

    await this.#options.ensureGraph();
    const chunker = this.#chunker(locality);
    const draft = new NoteContextDraft(this.#options.maxCharacters ?? NOTE_CONTEXT_CHARACTERS);

    for (const [uuid, ordinal] of firstOrdinals(refs)) {
      if (signal?.aborted) return EMPTY_NOTE_CONTEXT;
      if (draft.remaining < MIN_PIECE_CHARACTERS) break;

      const nodes = await this.#nodesFor(uuid);
      if (nodes.length > 0) draft.add(await chunker.render(nodes, draft.remaining, new Map([[uuid, ordinal]])));
    }

    return draft.finish();
  }
}

/** Each found block once, with the fragment it was first found by. */
function firstOrdinals(refs: readonly NoteRef[]): Map<string, number> {
  const ordinals = new Map<string, number>();

  for (const ref of refs) {
    const uuid = ref.uuid.toLowerCase();
    if (!ordinals.has(uuid)) ordinals.set(uuid, ref.ordinal);
  }

  return ordinals;
}

/** Joins rendered sources within the character budget, numbering them in the combined text. */
class NoteContextDraft {
  readonly #maximum: number;
  readonly #sources: RagSource[] = [];
  readonly #sentUuidsBySource: string[][] = [];
  #text = '';

  constructor(maximum: number) {
    this.#maximum = maximum;
  }

  get #separator(): string {
    return this.#text === '' ? '' : SOURCE_SEPARATOR;
  }

  get remaining(): number {
    return this.#maximum - this.#text.length - this.#separator.length;
  }

  /** Adds one rendered source. One that is empty, or no longer fits once numbered, is left out. */
  add(rendered: Awaited<ReturnType<RagChunker['render']>>): void {
    if (rendered.text === '' || rendered.sources.length === 0) return;

    const numbered = rendered.text.replace(FIRST_SOURCE_MARKER, `[${this.#sources.length + 1}]`);
    if (numbered.length > this.remaining) return;

    this.#text += `${this.#separator}${numbered}`;
    this.#sources.push(...rendered.sources);
    this.#sentUuidsBySource.push(...rendered.sentUuidsBySource.map((uuids) => [...uuids]));
  }

  finish(): NoteContext {
    if (this.#text === '') return EMPTY_NOTE_CONTEXT;

    return {
      text: this.#text,
      sources: this.#sources,
      sentUuidsBySource: this.#sentUuidsBySource,
      sentUuids: [...new Set(this.#sentUuidsBySource.flat())],
    };
  }
}
