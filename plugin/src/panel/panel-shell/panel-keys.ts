import type { KeyAction } from '../../contracts/plugin-contracts.ts';
import { actionFor, cleanKeys } from '../../settings/keyboard-shortcuts/index.ts';
import { MODAL_DIALOG_CLASS } from '../../shared/modal-dialog/modal-dialog-constants.ts';

const KEYBOARD_EVENT_TYPES = ['keydown', 'keyup', 'keypress'] as const;

export type PanelKeysOptions = {
  panelRoot: HTMLElement;
  signal: AbortSignal;
  /** Your shortcuts as saved; read for each key, so a change works at once. */
  savedKeys: () => Parameters<typeof cleanKeys>[0];
  /** False while something is open that the tabs wait for. */
  canRun: () => boolean;
  run: (action: KeyAction) => void;
  /** Applies the waiting card. False if there is none. */
  applyCard: () => boolean;
};

function claim(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

/** Takes the keys meant for the panel before Logseq or the app menu sees them. */
export function catchPanelKeys({ panelRoot, signal, savedKeys, canRun, run, applyCard }: PanelKeysOptions): void {
  const handleShortcut = (event: KeyboardEvent): void => {
    const action = actionFor(event, cleanKeys(savedKeys()));
    if (!action) return;

    claim(event);
    if (action === 'microphone' && event.repeat) return;
    // Claimed either way, so ⌘Q in a settings window doesn't quit Logseq, but that's no time to change tabs.
    const isInDialog = (event.target as HTMLElement).closest(`.${MODAL_DIALOG_CLASS.wrapper}`) !== null;
    if (!isInDialog && canRun()) run(action);
  };

  // A click anywhere in here keeps the focus here, or the shortcuts would miss it. For ⌘Q that
  // matters: what the panel doesn't take, the app menu does, and it quits Logseq.
  Object.assign(panelRoot, { tabIndex: -1 });
  panelRoot.addEventListener('keydown', handleShortcut, { capture: true, signal });
  // ⌘↩ answers a waiting card, before the chat input takes it for Send.
  panelRoot.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && applyCard()) claim(event);
    },
    { capture: true, signal },
  );

  // Typing in the panel must not trigger Logseq's keyboard shortcuts.
  for (const type of KEYBOARD_EVENT_TYPES) {
    panelRoot.addEventListener(type, (event) => event.stopPropagation(), { signal });
  }
}
