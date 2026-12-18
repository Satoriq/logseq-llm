import { PANEL_VERSION } from '../../metadata/panel-version.ts';

export const PANEL_CLASS = {
  main: 'lsai-main',
  head: 'lsai-head',
  newChatButton: 'lsai-icon lsai-head-new',
  sidebarToggle: 'lsai-icon lsai-side-toggle',
  closeButton: 'lsai-icon lsai-close',
  iconButton: 'lsai-icon',
  linkButton: 'lsai-linkbtn',
  alert: 'lsai-status lsai-alert',
  scrim: 'lsai-scrim',
  setupSlot: 'lsai-setup-wrap',
  setup: 'lsai-setup',
  setupLine: 'lsai-mono',
  area: 'lsai-area',
  apps: 'lsai-apps',
  active: 'lsai-on',
} as const;

export const CONNECTION_STATUS_CLASS = {
  neutral: 'lsai-status',
  good: 'lsai-status lsai-good',
  bad: 'lsai-status lsai-bad',
} as const;

export const SIDEBAR_CLASS = {
  root: 'lsai-side',
  row: 'lsai-nav',
  newChat: 'lsai-nav-new',
  search: 'lsai-nav lsai-search',
  searchInput: 'lsai-search-input',
  title: 'lsai-side-title',
  list: 'lsai-side-list',
  footer: 'lsai-side-foot',
  chatRow: 'lsai-chat-row',
  dot: 'lsai-dot',
  chatLine: 'lsai-chat-line',
  deleteButton: 'lsai-chat-bin',
  asking: 'lsai-asking',
  question: 'lsai-chat-ask',
  keep: 'lsai-chat-keep',
  confirmDelete: 'lsai-chat-delete',
} as const;

export const SPLIT_CLASS = {
  sash: 'lsai-sash',
  group: 'lsai-group',
  groupBody: 'lsai-group-body',
} as const;

export function splitClassName(direction: string): string {
  return `lsai-split lsai-split-${direction}`;
}

export function tabHoverElementId(hoverId: string): string {
  return `lsai-tab-hover-${hoverId}`;
}

const readyStatus = (engines: string): string => `Ready · panel ${PANEL_VERSION} · ${engines}`;

export const PANEL_TEXT = {
  newChat: 'New chat',
  untitledChat: 'Chat',
  toggleSidebar: 'Show or hide your chats',
  close: 'Close the panel',
  autoApplyApp:
    'Apply this and any further changes from this app, until it goes quiet for 2 minutes (10 minutes at most)',
  resizeSplit: 'Drag to resize, double-click for half and half',
} as const;

export const HANDOFF_TEXT = {
  /** By the engine the chat should have moved to. */
  unavailable: { bridge: 'the Bridge is not set up', plugin: 'browser-local models are unavailable' },
} as const;

export const SIDEBAR_TEXT = {
  newChat: 'New',
  newChatTitle: 'New chat in a new tab',
  search: 'Search',
  searchLabel: 'Search your chats',
  instructions: 'Global prompt',
  instructionsTitle: 'What the AI should know in every chat',
  settings: 'Plugin settings: models and keyboard',
  chats: 'Chats',
  deleteChat: 'Delete this chat',
  keep: 'Keep',
  keepTitle: 'Keep this chat',
  confirmDelete: 'Delete',
  confirmDeleteTitle: 'Delete this chat and its history',
  deleteQuestion: 'Delete for good?',
  deleteSavedQuestion: (page: string) => `Delete? The page "${page}" stays.`,
  deleteFailed: (message: string) => `This chat wasn't deleted: ${message}`,
} as const;

export const CONNECTION_TEXT = {
  connecting: 'Connecting…',
  reconnecting: (error: string | undefined) => `Reconnecting… ${error ?? ''}`,
  readyBoth: readyStatus('browser-local + Bridge'),
  readyBrowserLocal: readyStatus('browser-local models'),
  connected: (bridgeVersion: string, isProxied = false) =>
    `Connected${isProxied ? ' (via Logseq)' : ''} · panel ${PANEL_VERSION} · bridge ${bridgeVersion}`,
  bridgeUnavailable: (message: string) => `Bridge unavailable: ${message}`,
  browserLocalStillReady: 'Bridge unavailable; browser-local models are still ready.',
  nativeError: (message: string) => `Native DB runtime: ${message}`,
  nativeErrorFallback: 'The native DB runtime could not complete this request.',
} as const;

export const SETUP_TEXT = {
  noEngine: 'No chat engine is ready',
  openGraph: 'Open a Logseq DB graph to use browser-local models.',
  bridgeNoAnswer: 'Bridge did not answer.',
  repairEngine: 'Open Engine controls to repair or reconnect an engine.',
  addToken: 'Open Engine to install or connect the Bridge, for Claude Code, Codex, and Ollama.',
  tokenRejected: 'The bridge rejected the token',
  findToken:
    'Open Engine and press Connect to get the token again.',
  pasteToken: 'You can also paste the token into the plugin settings.',
  connectionRefused: 'The bridge refused this connection',
  origin: (origin: string) => `This plugin's origin is: ${origin}`,
  allowOrigin: 'If that is not in "allowedOrigins" in the bridge config.json, add it and restart the bridge.',
  unreachable: 'Cannot reach the bridge',
  installCommand: 'Open Engine to turn on or install the Bridge.',
} as const;

export const PANEL_ICON_SIZE_PX = 18;

export const TAB_HOVER_SIZE_PX = { minWidth: 120, gap: 6, margin: 8 } as const;

/** Where the dragged tab's label sits: off the pointer, and clear of the panel's right edge. */
export const DRAG_GHOST_OFFSET_PX = { pointer: 10, edge: 4 } as const;
