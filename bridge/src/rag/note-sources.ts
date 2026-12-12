import { createHash } from 'node:crypto';
import { RagChunker } from '../../../core/src/rag/rag-chunker.ts';
import type { RagSource } from '../../../core/src/rag/rag-chunker.ts';
import type { GraphPort } from '../../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo } from '../../../core/src/graph/graph-entities.ts';
import type { Locality } from '../chats/chat-store/index.ts';
import type { Policy } from '../policy/privacy-policy/index.ts';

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

export type NoteSourcesOptions = {
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  ensureGraph: () => Promise<void>;
  maxCharacters?: number;
};

const EMPTY: NoteContext = { text: '', sources: [], sentUuidsBySource: [], sentUuids: [] };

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
        { reader: this.#options.reader, policy: this.#options.policy, ensureGraph: this.#options.ensureGraph, propertyMode: 'values' },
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
    if (refs.length === 0 || signal?.aborted) return EMPTY;
    await this.#options.ensureGraph();
    const maximum = this.#options.maxCharacters ?? NOTE_CONTEXT_CHARACTERS;
    const chunker = this.#chunker(locality);
    const seen = new Set<string>();
    const sources: RagSource[] = [];
    const sentUuidsBySource: string[][] = [];
    let text = '';
    for (const ref of refs) {
      if (signal?.aborted) return EMPTY;
      const sourceUuid = ref.uuid.toLowerCase();
      if (seen.has(sourceUuid)) continue;
      seen.add(sourceUuid);
      const separator = text === '' ? '' : '\n\n';
      const remaining = maximum - text.length - separator.length;
      if (remaining < MIN_PIECE_CHARACTERS) break;
      const nodes = await this.#nodesFor(sourceUuid);
      if (nodes.length === 0) continue;
      const rendered = await chunker.render(nodes, remaining, new Map([[sourceUuid, ref.ordinal]]));
      if (rendered.text === '' || rendered.sources.length === 0) continue;
      // One source at a time, numbered in the combined result.
      const numbered = rendered.text.replace(/^\[1\]/gmu, `[${sources.length + 1}]`);
      if (text.length + separator.length + numbered.length > maximum) continue;
      text += `${separator}${numbered}`;
      sources.push(...rendered.sources);
      sentUuidsBySource.push(...rendered.sentUuidsBySource.map((uuids) => [...uuids]));
    }
    if (text === '') return EMPTY;
    return { text, sources, sentUuidsBySource, sentUuids: [...new Set(sentUuidsBySource.flat())] };
  }
}
