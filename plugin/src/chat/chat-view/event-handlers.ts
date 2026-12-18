import { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import type { BridgeEventOf, BridgeEventType } from '../../../../core/src/contracts/bridge-events.ts';
import { isUuid } from '../../../../core/src/shared/guards.ts';
import { MAX_PAGE_TITLE_CHARS } from '../../../../core/src/shared/text-limits.ts';
import type { BridgeEvent, EditorPort } from '../../contracts/plugin-contracts.ts';
import { answerPanelRequest } from '../panel-requests/index.ts';
import { RUN_TEXT } from './chat-view-constants.ts';
import type { RunView } from './run-view.ts';
import type { ViewServices } from './types.ts';

const MAX_SPOKEN_STATUS_CHARS = 120;
/** Editor events are commands for the live panel, never durable activity to replay later. */
const EDITOR_EVENT_FRESH_MS = 30_000;

/** What to do with each type of event; a type without a handler shows nothing. */
export type EventHandlers = { [Type in BridgeEventType]?: (event: BridgeEventOf<Type>) => void };

export function handleEvent(handlers: EventHandlers, event: BridgeEvent): void {
  const handler = handlers[event.type] as ((event: BridgeEvent) => void) | undefined;
  handler?.(event);
}

type RunPorts = {
  /** The run an event belongs to; a new one when none is live. */
  run: (event: BridgeEvent) => RunView;
  isLocalModel: () => boolean;
};

/** Events that only change the running reply. */
export function runEventHandlers({ run, isLocalModel }: RunPorts): EventHandlers {
  return {
    [BRIDGE_EVENT.ragContext]: (event) => run(event).noteSources(event.data),
    [BRIDGE_EVENT.textDelta]: (event) => run(event).addText(event.data.text),
    [BRIDGE_EVENT.status]: (event) => {
      const live = run(event);
      live.steps.fold();
      if (!live.hasText) live.setWord((event.data.text ?? RUN_TEXT.working).slice(0, MAX_SPOKEN_STATUS_CHARS));
    },
    [BRIDGE_EVENT.thinkingDelta]: (event) => {
      const live = run(event);
      const isShown = live.thinking.add(event.data.text, isLocalModel());
      if (isShown && !live.hasText) live.setWord(isLocalModel() ? RUN_TEXT.thinkingLocally : RUN_TEXT.thinking);
    },
    [BRIDGE_EVENT.toolStart]: (event) => run(event).startStep(event.data),
    [BRIDGE_EVENT.toolEnd]: (event) => run(event).steps.end(event.data),
    [BRIDGE_EVENT.toolWaiting]: (event) => {
      // The card says that for itself.
      const live = run(event);
      live.steps.fold();
      live.setWord(null);
    },
    [BRIDGE_EVENT.turnTimeoutContinued]: (event) => run(event).showTimeoutContinued(),
    [BRIDGE_EVENT.turnTrace]: (event) => run(event).showTrace(event.data.trace),
  };
}

/** A command for the panel rather than something to draw. */
export function isPanelCommand(event: BridgeEvent): boolean {
  return (
    event.type === BRIDGE_EVENT.editorOpenPage ||
    event.type === BRIDGE_EVENT.editorOpenBlock ||
    event.type === BRIDGE_EVENT.editorRenamePage ||
    event.type === BRIDGE_EVENT.notesSearch
  );
}

/** Opens a page or block a tool asked for, once. Stale events are intentionally ignored. */
function openInEditor(event: BridgeEvent, editor: EditorPort): void {
  const isFresh = event.seq > 0 && Number.isFinite(event.ts) && Date.now() - event.ts <= EDITOR_EVENT_FRESH_MS;
  if (!isFresh) return;

  try {
    if (event.type === BRIDGE_EVENT.editorOpenPage) {
      const { title } = event.data;
      if (title !== '' && title.length <= MAX_PAGE_TITLE_CHARS) editor.openPage(title);
    } else if (event.type === BRIDGE_EVENT.editorOpenBlock && isUuid(event.data.uuid)) {
      editor.openBlock(event.data.uuid.toLowerCase());
    }
  } catch {
    // Navigation is best-effort. It has no graph side effect to acknowledge.
  }
}

/**
 * Opens a page a model asked for, or answers its note search or an approved page rename (block
 * refs or done/failed, never text).
 */
export function obeyPanelCommand(
  event: BridgeEvent,
  dependencies: Pick<ViewServices, 'bridge' | 'editor' | 'showsGraph' | 'searchNotes'>,
): void {
  const { bridge, editor, searchNotes, showsGraph } = dependencies;
  const isAnswered = answerPanelRequest(event, {
    bridge,
    ...(showsGraph && { showsGraph }),
    ...(searchNotes && { searchNotes }),
    renamePage: (oldTitle, newTitle, pageUuid) => editor.renamePage(oldTitle, newTitle, pageUuid),
  });
  if (!isAnswered) openInEditor(event, editor);
}
