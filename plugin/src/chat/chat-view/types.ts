import type { ChatMeta, EditorPort, Prefs, ProviderInfo, RagSource, TurnTrace } from '../../contracts/plugin-contracts';
import type { BridgeClient, ConnState } from '../../transport/bridge-client/index';
import type { Usage } from '../../shared/usage-summary/index';
import type { BridgeSetupCommands } from '../../app/bridge-setup';
import type { BridgeProbe } from '../../app/logseq-bridge-client';
import type { PluginEngineChatClient } from '../../app/plugin-engine-chat-client';
import type { ModelChoice } from '../../shared/popup-menu';

export type ViewDeps = {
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
  /** Detects the safe, unauthenticated health endpoint before a token is configured. */
  bridgeProbe: () => Promise<BridgeProbe>;
  editor: EditorPort;
  prefs: { get: () => Prefs; set: (preferences: Partial<Prefs>) => void };
  providers: () => ProviderInfo[];
  /** An unused tab may move between native and Bridge routes when its model changes. */
  routeForProvider?: (provider: string) => 'plugin' | 'bridge' | null;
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
  /** False when there are no usage credits, as far as is known. */
  credits: () => boolean;
  /** A shared preference changed here (context picker), so the other views follow. */
  onPrefs: () => void;
  onBridgeRestart: () => void;
  /** The built-in rules, on the Global prompt page. */
  openRules: () => void;
  /**
   * Searches the panel's note index when a Bridge model calls search_knowledge.
   * Block refs only: the Bridge re-reads them through the model's privacy view.
   */
  searchNotes?: (request: { query: string; locality: 'local' | 'cloud'; graph: string }) => Promise<{ uuid: string; ordinal: number }[]>;
  /** True when this Logseq window shows the graph the Bridge reads (another window may answer). */
  showsGraph?: (bridgeGraph: string) => Promise<boolean>;
};

export type Live = {
  turnId: string | undefined;
  /** The compact receipt for actions; the streamed answer is a neighbouring message. */
  root: HTMLElement;
  answer: HTMLElement;
  /** The one-line state summary for this agent run. */
  header: HTMLElement;
  head: HTMLButtonElement;
  state: HTMLElement;
  summary: HTMLElement;
  count: HTMLElement;
  /** A compact, content-free summary of the model context used for this turn. */
  contextButton: HTMLButtonElement;
  contextLabel: HTMLElement;
  /** Fills as the window fills, and reddens near the end. */
  contextRing: SVGSVGElement;
  context?: { used: number; window: number };
  contextPopover?: HTMLElement;
  closeContextPopover?: () => void;
  /** The detail below the run header. It folds, never the answer itself. */
  trace: HTMLElement;
  /** Content-free model, retrieval, tool, and approval timing receipt. */
  inspector?: HTMLElement;
  /** Folded by default: only its one-line summary shows until you open it. */
  inspectorOpen?: boolean;
  turnTrace?: TurnTrace;
  body: HTMLElement;
  /** Tool actions stay open while they are current, then fold to one summary line. */
  steps: HTMLElement;
  stepsHead: HTMLButtonElement;
  stepsBody: HTMLElement;
  /** Tool actions are the most recent visible activity in this run. */
  stepsCurrent: boolean;
  /** A bounded box with what the model thought, one entry per pass, the latest text kept. */
  thinking: HTMLElement;
  thinkingBody: HTMLElement;
  thinkingPasses: number;
  /** One entry per reasoning pass; text from the same pass is added to it. */
  thinkingOpen: boolean;
  /** The current pass's text. */
  thinkingSaid: HTMLElement | undefined;
  /** You opened or closed the steps yourself: don't fold them for you. */
  stepsTouched: boolean;
  /** Changes go here, so a reply reads after what it did. */
  slot: HTMLElement;
  /** "Working for 12s" while there's nothing else to look at. */
  status: HTMLElement;
  /** What's happening, or null to say nothing. */
  word: string | null;
  timed: boolean;
  startedAt: number;
  timer: ReturnType<typeof setInterval> | undefined;
  foot: HTMLElement;
  /** The API safety-deadline prompt, if this reply has entered its final warning period. */
  timeoutWarning?: { root: HTMLElement; text: HTMLElement; button: HTMLButtonElement };
  label: string;
  text: string;
  /** Cloud-safe source labels that the bridge actually supplied to this answer. */
  ragSources: RagSource[];
  phase: 'working' | 'review' | 'completed' | 'failed' | 'stopped';
  stepRows: Map<string, { row: HTMLElement; text: HTMLElement; rest: string }>;
};
