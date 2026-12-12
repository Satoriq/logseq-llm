import type { BridgeEvent } from '../contracts/plugin-contracts';
import { answerPanelRequest } from '../chat/panel-requests/index.ts';
import type { PanelRequestDeps } from '../chat/panel-requests/index.ts';
import type { BridgeClient } from '../transport/bridge-client/index';

/** The Bridge's fixed chats (bridge/src/mcp/client-connections, automation/graph-request-worker). */
export const APPS_CHAT_ID = '00000000-0000-4000-8000-0000000000a1';
export const INBOX_CHAT_ID = '00000000-0000-4000-8000-0000000000a3';

/** Approval events kept for a panel opened later. */
const MAX_APP_EVENTS = 300;
/** A card or draft younger than this opens the panel; a replayed older one doesn't. */
const FRESH_CARD_MS = 30_000;

type ChannelBridge = Pick<BridgeClient, 'subscribe' | 'completeNoteSearch' | 'completeEditorAction'>;

export type BridgeChannelPanel = {
  appEvent(event: BridgeEvent): void;
  inboxChanged(): Promise<void>;
};

export type BridgeChannelsDeps = {
  bridge: () => ChannelBridge | null;
  panel: () => BridgeChannelPanel | null;
  /** Opens the panel (it may not exist yet). */
  open: () => void;
  requests: Omit<PanelRequestDeps, 'bridge'>;
  now?: () => number;
};

/**
 * Follows the Bridge's Connected apps and Inbox chats while Logseq runs, panel open or not.
 * Following Connected apps is what tells the Bridge a card from Claude Desktop or Codex can be
 * seen (otherwise their writes are refused at once), and it is how those apps search the note
 * index and rename pages through this window. The Inbox stream keeps the @ai list current.
 */
export class BridgeChannels {
  readonly #deps: BridgeChannelsDeps;
  readonly #appEvents: BridgeEvent[] = [];
  #stops: (() => void)[] = [];

  constructor(deps: BridgeChannelsDeps) {
    this.#deps = deps;
  }

  /** (Re)connects both channels, for a new Bridge URL or token. */
  start(): void {
    this.stop();
    const bridge = this.#deps.bridge();
    if (!bridge) return;
    this.#stops = [
      bridge.subscribe(APPS_CHAT_ID, 0, (event) => this.#onApp(bridge, event), () => undefined),
      bridge.subscribe(INBOX_CHAT_ID, 0, (event) => this.#onInbox(event), () => undefined),
    ];
  }

  stop(): void {
    for (const stop of this.#stops) stop();
    this.#stops = [];
    this.#appEvents.length = 0;
  }

  /** A panel created after cards arrived gets them too. */
  replayTo(panel: BridgeChannelPanel): void {
    for (const event of this.#appEvents) panel.appEvent(event);
  }

  #fresh(event: BridgeEvent): boolean {
    return (this.#deps.now?.() ?? Date.now()) - event.ts < FRESH_CARD_MS;
  }

  #onApp(bridge: ChannelBridge, event: BridgeEvent): void {
    if (answerPanelRequest(event, { ...this.#deps.requests, bridge })) return;
    if (!event.type.startsWith('approval.')) return;
    this.#appEvents.push(event);
    if (this.#appEvents.length > MAX_APP_EVENTS) this.#appEvents.shift();
    this.#deps.panel()?.appEvent(event);
    // The backlog replays old cards on every start, and those shouldn't pop the panel open.
    if (event.type === 'approval.request' && event.data.auto !== true && this.#fresh(event)) this.#deps.open();
  }

  #onInbox(event: BridgeEvent): void {
    if (event.type !== 'inbox.changed') return;
    void this.#deps.panel()?.inboxChanged();
    if ((event.data.state === 'draft' || event.data.state === 'waiting') && this.#fresh(event)) this.#deps.open();
  }
}
