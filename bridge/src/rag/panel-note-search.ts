import { objectInput } from '../../../core/src/tools/input-schema.ts';
import { BRIDGE_EVENT } from '../../../core/src/contracts/bridge-events.ts';
import type { BridgeEventEmitter } from '../../../core/src/contracts/bridge-events.ts';
import { randomUUID } from 'node:crypto';
import { argString, ToolInputError } from '../tools/tool-contracts/index.ts';
import type { ToolDef } from '../tools/tool-contracts/index.ts';
import type { NoteRef, NoteSources } from './note-sources.ts';
import { MAX_ERROR_TEXT_CHARS, MAX_QUOTED_TEXT_CHARS } from '../../../core/src/shared/text-limits.ts';
import { displayText } from '../../../core/src/shared/text-format.ts';

/** The panel embeds the query and searches its index; a cold model load can take a while. */
const DEFAULT_TIMEOUT_MS = 45_000;
const MAX_QUERY_CHARACTERS = 2_000;

type Pending = { resolve: (refs: NoteRef[]) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };

/** Where a request goes: a panel chat's event stream, or the Connected apps channel. */
export type PanelChannel = {
  chatId: string;
  emit: BridgeEventEmitter;
  app?: boolean;
};

export type PanelNoteSearchOptions = {
  /** True while a panel shows this chat or follows Connected apps (it can answer, as it can show cards). */
  panelWatching: (chatId: string) => boolean;
  /** The Logseq graph the Bridge reads now. The panel answers only for the same graph. */
  graph: () => string | null;
  timeoutMs?: number;
};

/**
 * Semantic note search has one index: the panel's browser index. When a
 * Bridge model calls `search_knowledge`, this asks the panel showing that
 * chat to search, through the chat's own event stream (a connected app's
 * call goes through the Connected apps channel instead); the panel answers
 * with block refs only (POST /v1/note-search/:id). The Bridge then re-reads
 * those blocks through the model's privacy view (NoteSources), so the panel
 * never decides what a model may read. A Logseq window that shows another
 * graph stays silent, so a second window can't answer for the wrong graph.
 */
export class PanelNoteSearch {
  readonly #options: PanelNoteSearchOptions;
  readonly #pending = new Map<string, Pending>();

  constructor(options: PanelNoteSearchOptions) {
    this.#options = options;
  }

  async request(
    channel: PanelChannel,
    { query, locality }: { query: string; locality: 'local' | 'cloud' },
    signal?: AbortSignal,
  ): Promise<NoteRef[]> {
    if (!this.#options.panelWatching(channel.chatId)) {
      throw new ToolInputError(
        channel.app
          ? "Search by meaning needs Logseq open with the Logseq AI plugin, and it isn't connected to the Bridge right now. Use the other search tools."
          : 'Note search runs in the Logseq AI panel, and no panel is showing this chat right now. Use the other search tools.',
      );
    }

    const graph = this.#options.graph();
    if (!graph) throw new ToolInputError('No Logseq graph is open.');

    const id = randomUUID();
    const done = new Promise<NoteRef[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(
          new ToolInputError(
            "Logseq's note search did not answer in time (Logseq may show a different graph than the Bridge reads). Use the other search tools.",
          ),
        );
      }, this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      timer.unref();
      this.#pending.set(id, { resolve, reject, timer });
    });

    const onAbort = (): void => {
      this.#settle(id, new Error('cancelled'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    channel.emit(BRIDGE_EVENT.notesSearch, { id, query, locality, graph });

    try {
      return await done;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /** The panel's answer: refs, or why it could not search. False when nothing waits for this id. */
  complete(id: string, result: { refs: NoteRef[] } | { error: string }): boolean {
    return this.#settle(
      id,
      'refs' in result ? result.refs : new ToolInputError(result.error.slice(0, MAX_ERROR_TEXT_CHARS)),
    );
  }

  #settle(id: string, outcome: NoteRef[] | Error): boolean {
    const pending = this.#pending.get(id);
    if (!pending) return false;

    this.#pending.delete(id);
    clearTimeout(pending.timer);
    if (outcome instanceof Error) pending.reject(outcome);
    else pending.resolve(outcome);

    return true;
  }
}

/**
 * Claude's (and the other Bridge models') semantic search, backed by the panel's index.
 * With `apps`, connected apps (Claude Desktop, Codex) get it too, through that channel.
 */
export function searchKnowledgeTool(search: PanelNoteSearch, sources: NoteSources, apps?: PanelChannel): ToolDef {
  return {
    name: 'search_knowledge',
    kind: 'read',
    // Not in @ai turns: they run with nobody watching, so nothing answers in time.
    chatOnly: true,
    ...(apps ? { apps: true } : {}),
    description:
      "Semantic and exact-word search over the user's Logseq note index (built in the Logseq AI panel). " +
      'Notes added to the question automatically are only close matches; this search also finds loosely related ones, so use it when those are missing or not enough. ' +
      'Use a short standalone query; include exact names, numbers or codes when they matter. Results are privacy-filtered and cite the original blocks.',
    inputSchema: objectInput(
      {
        query: {
          type: 'string',
          description: 'Short standalone query, with exact names, numbers or codes when useful',
        },
      },
      ['query'],
    ),
    label: (args) => `searching your notes for "${displayText(args.query).slice(0, MAX_QUOTED_TEXT_CHARS)}"`,
    run: async (args, toolContext) => {
      const query = argString(args, 'query', { required: true, max: MAX_QUERY_CHARACTERS }).trim();
      if (query === '') throw new ToolInputError('"query" is empty');

      const { chatId, emit } = toolContext;
      const chatChannel = chatId && emit ? { chatId, emit } : undefined;
      const channel = toolContext.client ? apps : chatChannel;
      if (!channel) throw new ToolInputError('Note search runs only in Logseq AI panel chats and connected apps.');

      const refs = await search.request(channel, { query, locality: toolContext.locality }, toolContext.signal);
      const found = await sources.render(refs, toolContext.locality, toolContext.signal);

      if (found.text === '') {
        return {
          text: refs.length === 0 ? 'No matching notes in the index.' : 'No matching notes this model may read.',
          sentUuids: [],
          hiddenCount: 0,
        };
      }

      return { text: found.text, sentUuids: found.sentUuids, hiddenCount: 0 };
    },
  };
}
