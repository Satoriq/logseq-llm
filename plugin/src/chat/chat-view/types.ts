import type { ChatMeta, EditorPort, Prefs, ProviderInfo } from '../../contracts/plugin-contracts';
import type { BridgeClient, ConnState } from '../../transport/bridge-client/index';
import type { Usage } from '../../shared/usage-summary/index';
import type { BridgeServiceControls } from '../../app/bridge-service/types';
import type { BridgeSetupCommands } from '../../app/bridge-setup';
import type { BridgeProbe } from '../../app/logseq-bridge-client';
import type { PluginEngineChatClient } from '../../app/plugin-engine-chat-client';
import type { ModelChoice } from '../../shared/popup-menu';
import type { DictationPort } from '../dictation-button/types';

export type ViewServices = {
  doc: Document;
  /** The Plugin-engine tab reuses this shell but has a deliberately smaller, local-only surface. */
  engine?: 'plugin';
  /** null when the bridge URL/token isn't configured yet. */
  bridge: BridgeClient | null;
  /** The independently configured Bridge, even when this tab itself uses native Qwen. */
  bridgeService?: BridgeClient | null;
  /** Narrow native-runtime controls used only by the Engine popup. */
  pluginEngine?: PluginEngineChatClient;
  /** Copyable user-initiated setup commands for this installed plugin folder. */
  bridgeSetup: BridgeSetupCommands;
  /** The Bridge's one-click buttons; absent where only the copyable commands work. */
  bridgeControls?: BridgeServiceControls | undefined;
  /** Detects the safe, unauthenticated health endpoint before a token is configured. */
  bridgeProbe: () => Promise<BridgeProbe>;
  editor: EditorPort;
  prefs: { get: () => Prefs; set: (preferences: Partial<Prefs>) => void };
  refreshModels?: () => Promise<boolean>;
  providers: () => ProviderInfo[];
  /** An unused tab may move between native and Bridge routes when its model changes. */
  routeForProvider?: (provider: string) => 'plugin' | 'bridge' | null;
  /** False when there are no usage credits, as far as is known. */
  credits: () => boolean;
  /**
   * Searches the panel's note index when a Bridge model calls search_knowledge.
   * Block refs only: the Bridge re-reads them through the model's privacy view.
   */
  searchNotes?: (request: {
    query: string;
    locality: 'local' | 'cloud';
    graph: string;
  }) => Promise<{ uuid: string; ordinal: number }[]>;
  /** True when this Logseq window shows the graph the Bridge reads (another window may answer). */
  showsGraph?: (bridgeGraph: string) => Promise<boolean>;
  /** Speech to text on this Mac (the voice model the settings pick); absent hides the mic. */
  dictation?: DictationPort;
};

export type ViewCallbacks = {
  onRouteChoice?: (choice: ModelChoice) => void;
  /** A started chat continues on the other engine (browser-local ↔ Bridge). */
  onHandOff?: (choice: ModelChoice) => Promise<void>;
  /** Something the tab row shows changed, or something worth saving. */
  onChange: () => void;
  /** The selected provider changed, so provider-specific banners can refresh. */
  onProviderChange: () => void;
  onFocus: () => void;
  onChatCreated: (chat: ChatMeta) => void;
  onConn: (connection: ConnState) => void;
  onError: (error: unknown) => void;
  /** What Claude said about the plan's limit. */
  onUsage: (usage: Usage) => void;
  /** A shared preference changed here (context picker), so the other views follow. */
  onPrefs: () => void;
  onBridgeRestart: () => void;
  /** The system prompt, on the Global prompt page. */
  openRules: () => void;
};

export type ViewDeps = { services: ViewServices; callbacks: ViewCallbacks };
