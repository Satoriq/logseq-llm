import type { BridgeEvent } from '../../contracts/plugin-contracts';

/** A request older than this is history (a replayed event log), never work to do again. */
export const PANEL_REQUEST_FRESH_MS = 30_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type NoteRef = { uuid: string; ordinal: number };

export type PanelRequestDeps = {
  bridge: {
    completeNoteSearch(id: string, result: { refs: readonly NoteRef[] } | { error: string }): Promise<unknown>;
    completeEditorAction(id: string, ok: boolean, message?: string): Promise<unknown>;
  } | null;
  /**
   * True when this Logseq window shows the graph the Bridge reads. Another window (a second
   * Logseq app on the same Bridge) may show it, so a window with another graph stays silent.
   */
  showsGraph?: (bridgeGraph: string) => Promise<boolean>;
  searchNotes?: (request: { query: string; locality: 'local' | 'cloud'; graph: string }) => Promise<NoteRef[]>;
  renamePage?: (oldTitle: string, newTitle: string, pageUuid: string) => Promise<void>;
};

export function isFreshPanelRequest(event: BridgeEvent, now = Date.now()): boolean {
  return event.seq > 0 && Number.isFinite(event.ts) && now - event.ts <= PANEL_REQUEST_FRESH_MS;
}

/**
 * Answers the Bridge's requests for this panel's note index (`notes.search`) and Logseq's
 * editor (`editor.rename_page`), from a chat tab or the Connected apps channel. The answer is
 * block ids or a done/failed flag, never note text: the Bridge re-reads and filters for the model.
 * Returns true when the event was such a request, answered or deliberately ignored.
 */
export function answerPanelRequest(event: BridgeEvent, deps: PanelRequestDeps): boolean {
  if (event.type !== 'notes.search' && event.type !== 'editor.rename_page') return false;
  if (!isFreshPanelRequest(event)) return true;
  const id = typeof event.data.id === 'string' ? event.data.id : '';
  const graph = typeof event.data.graph === 'string' ? event.data.graph : '';
  const bridge = deps.bridge;
  if (!bridge || !UUID.test(id)) return true;
  const mine = async (): Promise<boolean> => graph === '' || !deps.showsGraph || (await deps.showsGraph(graph).catch(() => false));

  if (event.type === 'notes.search') {
    const query = typeof event.data.query === 'string' ? event.data.query : '';
    const locality = event.data.locality === 'local' ? 'local' : 'cloud';
    if (query.trim() === '' || query.length > 2000 || graph === '') return true;
    void (async () => {
      if (!(await mine())) return;
      try {
        if (!deps.searchNotes) throw new Error("This panel can't search its note index.");
        await bridge.completeNoteSearch(id, { refs: await deps.searchNotes({ query, locality, graph }) });
      } catch (error) {
        await bridge.completeNoteSearch(id, { error: error instanceof Error ? error.message.slice(0, 300) : 'The note search failed.' }).catch(() => undefined);
      }
    })();
    return true;
  }

  const oldTitle = typeof event.data.oldTitle === 'string' ? event.data.oldTitle : '';
  const newTitle = typeof event.data.newTitle === 'string' ? event.data.newTitle : '';
  const pageUuid = typeof event.data.pageUuid === 'string' ? event.data.pageUuid : '';
  if (!UUID.test(pageUuid) || oldTitle === '' || newTitle === '' || oldTitle.length > 300 || newTitle.length > 300) return true;
  void (async () => {
    if (!(await mine())) return;
    try {
      if (!deps.renamePage) throw new Error("This panel can't rename pages.");
      await deps.renamePage(oldTitle, newTitle, pageUuid.toLowerCase());
      await bridge.completeEditorAction(id, true);
    } catch (error) {
      await bridge.completeEditorAction(id, false, (error instanceof Error ? error.message : 'Logseq did not rename the page.').slice(0, 500)).catch(() => undefined);
    }
  })();
  return true;
}
