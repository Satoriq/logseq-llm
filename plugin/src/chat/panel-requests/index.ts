import { isUuid } from '../../../../core/src/shared/guards.ts';
import { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import type { BridgeEvent } from '../../contracts/plugin-contracts';
import {
  MAX_ERROR_TEXT_CHARS,
  MAX_FAILURE_DETAIL_CHARS,
  MAX_PAGE_TITLE_CHARS,
} from '../../../../core/src/shared/text-limits.ts';

const MAX_QUERY_CHARS = 2_000;

/** A request older than this is history (a replayed event log), never work to do again. */
export const PANEL_REQUEST_FRESH_MS = 30_000;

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

function isUsablePageTitle(title: string): boolean {
  return title !== '' && title.length <= MAX_PAGE_TITLE_CHARS;
}

function renameFailure(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Logseq did not rename the page.';
  return message.slice(0, MAX_FAILURE_DETAIL_CHARS);
}

type PanelBridge = NonNullable<PanelRequestDeps['bridge']>;
type NoteSearchRequest = { id: string; query: string; locality: 'local' | 'cloud'; graph?: string };
type RenameRequest = { id: string; oldTitle: string; newTitle: string; pageUuid: string; graph?: string };

function isUsableSearch({ query, graph = '' }: NoteSearchRequest): boolean {
  return query.trim() !== '' && query.length <= MAX_QUERY_CHARS && graph !== '';
}

function isUsableRename({ oldTitle, newTitle, pageUuid }: RenameRequest): boolean {
  return isUuid(pageUuid) && isUsablePageTitle(oldTitle) && isUsablePageTitle(newTitle);
}

async function isForOpenGraph(graph: string, { showsGraph }: PanelRequestDeps): Promise<boolean> {
  return graph === '' || !showsGraph || (await showsGraph(graph).catch(() => false));
}

async function answerNoteSearch(
  { id, query, locality, graph = '' }: NoteSearchRequest,
  bridge: PanelBridge,
  dependencies: PanelRequestDeps,
): Promise<void> {
  if (!(await isForOpenGraph(graph, dependencies))) return;

  try {
    if (!dependencies.searchNotes) throw new Error("This panel can't search its note index.");

    await bridge.completeNoteSearch(id, { refs: await dependencies.searchNotes({ query, locality, graph }) });
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, MAX_ERROR_TEXT_CHARS) : 'The note search failed.';
    await bridge.completeNoteSearch(id, { error: message }).catch(() => undefined);
  }
}

async function answerRename(
  { id, oldTitle, newTitle, pageUuid, graph = '' }: RenameRequest,
  bridge: PanelBridge,
  dependencies: PanelRequestDeps,
): Promise<void> {
  if (!(await isForOpenGraph(graph, dependencies))) return;

  try {
    if (!dependencies.renamePage) throw new Error("This panel can't rename pages.");

    await dependencies.renamePage(oldTitle, newTitle, pageUuid.toLowerCase());
    await bridge.completeEditorAction(id, true);
  } catch (error) {
    await bridge.completeEditorAction(id, false, renameFailure(error)).catch(() => undefined);
  }
}

/**
 * Answers the Bridge's requests for this panel's note index (`notes.search`) and Logseq's
 * editor (`editor.rename_page`), from a chat tab or the Connected apps channel. The answer is
 * block ids or a done/failed flag, never note text: the Bridge re-reads and filters for the model.
 * Returns true when the event was such a request, answered or deliberately ignored.
 */
export function answerPanelRequest(event: BridgeEvent, dependencies: PanelRequestDeps): boolean {
  if (event.type !== BRIDGE_EVENT.notesSearch && event.type !== BRIDGE_EVENT.editorRenamePage) return false;

  const { bridge } = dependencies;
  if (!isFreshPanelRequest(event) || !bridge || !isUuid(event.data.id)) return true;

  if (event.type === BRIDGE_EVENT.notesSearch) {
    if (isUsableSearch(event.data)) void answerNoteSearch(event.data, bridge, dependencies);
  } else if (isUsableRename(event.data)) {
    void answerRename(event.data, bridge, dependencies);
  }

  return true;
}
