import type { EditorPort, Prefs } from '../../contracts/plugin-contracts';
import type { BridgeClient } from '../../transport/bridge-client/index';
import type { Zone } from '../../workspace/tab-layout/index';
import type { BridgeSetupCommands } from '../../app/bridge-setup';
import type { BridgeProbe } from '../../app/logseq-bridge-client';
import type { PluginEngineChatClient } from '../../app/plugin-engine-chat-client';

export type PanelDeps = {
  doc: Document;
  /** null when the bridge URL/token isn't configured yet. */
  bridge: BridgeClient | null;
  /** Copyable user-initiated setup commands for this installed plugin folder. */
  bridgeSetup: BridgeSetupCommands;
  /** Detects the safe, unauthenticated health endpoint before a token is configured. */
  bridgeProbe: () => Promise<BridgeProbe>;
  editor: EditorPort;
  prefs: { get: () => Prefs; set: (preferences: Partial<Prefs>) => void };
  /** Explicit beta route only; absent keeps the historical Bridge-only panel. */
  pluginEngine?: PluginEngineChatClient;
  /**
   * Searches the panel's note index when a Bridge model calls search_knowledge.
   * Block refs only: the Bridge re-reads them through the model's privacy view.
   */
  searchNotes?: (request: { query: string; locality: 'local' | 'cloud'; graph: string }) => Promise<{ uuid: string; ordinal: number }[]>;
  /** True when this Logseq window shows the graph the Bridge reads (another window may answer). */
  showsGraph?: (bridgeGraph: string) => Promise<boolean>;
  onClose: () => void;
};

export type Drop = { groupId: string; zone: Zone; index?: number; rect: DOMRect };
