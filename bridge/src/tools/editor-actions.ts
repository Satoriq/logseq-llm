import { BRIDGE_EVENT, type BridgeEventEmitter } from '../../../core/src/contracts/bridge-events.ts';
import { randomUUID } from 'node:crypto';
import { ToolInputError } from './tool-contracts/index.ts';
import type { ToolContext } from './tool-contracts/index.ts';
import { MAX_FAILURE_DETAIL_CHARS } from '../../../core/src/shared/text-limits.ts';

const DEFAULT_TIMEOUT_MS = 30_000;

export type EditorActionsOptions = {
  timeoutMs?: number;
  /** Sends an event on the Connected apps channel, which the plugin follows while Logseq runs. */
  appEvents?: BridgeEventEmitter;
  /** The graph the Bridge reads. A Logseq window showing another graph ignores the request. */
  graph?: () => string | null;
};

/** `pageUuid` is the identity the plugin checks before it renames. */
export type PageRename = { oldTitle: string; newTitle: string; pageUuid: string };

/**
 * The bridge owns policy and approvals; the plugin owns Logseq's UI-only APIs. This tiny
 * request/reply channel lets an approved bridge change use an SDK operation (currently rename
 * page) without ever giving a model a direct plugin-control HTTP route. A connected app's
 * request goes on the Connected apps channel, which the plugin follows while Logseq runs.
 */
export class EditorActions {
  readonly timeoutMs: number;
  readonly #appEvents: EditorActionsOptions['appEvents'];
  readonly #graph: EditorActionsOptions['graph'];
  #pending = new Map<string, { resolve: () => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>();

  constructor(options: EditorActionsOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#appEvents = options.appEvents;
    this.#graph = options.graph;
  }

  /** Connected apps can rename only when the Bridge has their channel. */
  get forApps(): boolean {
    return this.#appEvents !== undefined;
  }

  async renamePage(toolContext: ToolContext, rename: PageRename): Promise<void> {
    const emit = toolContext.client ? this.#appEvents : toolContext.emit;
    if (!emit) throw new ToolInputError('Renaming a page needs the Logseq AI panel, which controls the Logseq editor.');

    const id = randomUUID();
    const done = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(
          new Error(
            'The Logseq plugin did not confirm the page rename (Logseq may be closed or show a different graph). Nothing else was changed.',
          ),
        );
      }, this.timeoutMs);
      timer.unref();
      this.#pending.set(id, { resolve, reject, timer });
    });
    // The plugin verifies this identity immediately before invoking the SDK. That closes the
    // remaining card-to-editor race where a user could rename/delete and recreate the old title.
    const graph = this.#graph?.() ?? null;
    emit(BRIDGE_EVENT.editorRenamePage, { id, ...rename, ...(graph ? { graph } : {}) });
    return done;
  }

  /** Called only by the panel-token HTTP route after it calls Logseq.Editor.renamePage. */
  complete(id: string, ok: boolean, message?: string): boolean {
    const pending = this.#pending.get(id);
    if (!pending) return false;

    this.#pending.delete(id);
    clearTimeout(pending.timer);

    if (ok) pending.resolve();
    else {
      pending.reject(
        new Error(message ? message.slice(0, MAX_FAILURE_DETAIL_CHARS) : 'Logseq did not rename the page.'),
      );
    }

    return true;
  }
}
