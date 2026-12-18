import type { ViewServices } from '../../chat/chat-view/types.ts';
import type { Zone } from '../../workspace/tab-layout/index';

/** Services shared by all tabs. The panel picks the active engine per tab. */
export type PanelDeps = Pick<
  ViewServices,
  | 'doc'
  | 'bridge'
  | 'bridgeSetup'
  | 'bridgeControls'
  | 'bridgeProbe'
  | 'editor'
  | 'prefs'
  | 'pluginEngine'
  | 'searchNotes'
  | 'showsGraph'
  | 'dictation'
> & { onClose: () => void };

export type Drop = { groupId: string; zone: Zone; index?: number; rect: DOMRect };
