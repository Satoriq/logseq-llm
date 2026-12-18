import { allTabs, createTabLayoutId, newGroup, parseLayout } from '../../workspace/tab-layout/index.ts';
import type { LayoutNode } from '../../workspace/tab-layout/index.ts';
import type { Engines } from './engines.ts';
import type { PanelDeps } from './types.ts';
import { createTab } from './tab-workspace.ts';

/** The tabs as you left them, fitted to the engines and chats there are now; one empty tab otherwise. */
export function restoreLayout(saved: string | undefined, engines: Engines): LayoutNode {
  const layout =
    (saved ? parseLayout(saved) : null) ?? newGroup(createTabLayoutId(), createTab(engines.preferredEngine()));
  for (const tab of allTabs(layout)) engines.adoptTab(tab);

  return layout;
}

/**
 * Older native builds used the Bridge Ollama id for their browser-local Qwen route. Upgrades that
 * exact persisted model pick before Bridge's real Ollama provider gets a chance to interpret it.
 */
export function upgradeSavedProvider(prefs: PanelDeps['prefs'], engines: Engines): void {
  const saved = prefs.get();
  const provider = engines.legacyLocalProvider(saved.provider, saved.model);
  if (provider) prefs.set({ provider });
}
