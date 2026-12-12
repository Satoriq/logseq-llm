import css from '../../src/styles/panel-theme.css';
import { Panel } from '../../src/panel/panel-shell/index';
import type { BridgeClient, ConnState } from '../../src/transport/bridge-client/index';
import type { PluginEngineChatClient } from '../../src/app/plugin-engine-chat-client';
import type { ApprovalView, BridgeEvent, ChatMeta, ChatState, ContextPreferences, EditorPort, Job, Prefs, ProviderInfo } from '../../src/contracts/plugin-contracts';

type FixtureState = 'empty' | 'starting' | 'working' | 'detailed' | 'review' | 'banned' | 'queued' | 'cancelling' | 'complete' | 'error';

const query = new URLSearchParams(globalThis.location.search);
const fixture = (query.get('state') ?? 'working') as FixtureState;
const theme = query.get('theme') === 'light' ? 'light' : 'dark';
const wide = query.get('width') === 'wide';
const root = document.querySelector<HTMLElement>('#lsai-panel');
if (!root) throw new Error('Missing visual fixture root');

document.documentElement.dataset.theme = theme;
document.body.style.margin = '0';
document.body.style.minHeight = '100vh';
document.body.style.background = theme === 'dark' ? '#17181c' : '#f7f7fb';
root.style.setProperty('--lsai-size', wide ? '100vw' : '100vw');

const style = document.createElement('style');
style.textContent = `${css}\nhtml, body { overflow: hidden; } #lsai-panel { position: relative !important; inset: auto !important; min-height: 100vh; border: 0 !important; border-radius: 0 !important; }`;
document.head.appendChild(style);

const epoch = 'fixture-epoch';
const now = 1_794_000_000_000;
const chat: ChatMeta = { id: 'fixture-chat', title: 'Review current page', createdAt: now - 60_000, updatedAt: now };
const providers: ProviderInfo[] = [
  { id: 'claude', label: 'Claude', locality: 'cloud', webSearch: true, models: [{ id: 'opus', label: 'Opus', efforts: ['auto', 'low', 'medium', 'high'] }] },
  { id: 'ollama', label: 'Ollama', locality: 'local', models: [{ id: 'gemma4:12b', label: 'gemma4:12b', efforts: ['auto', 'low', 'medium', 'high'] }] },
];
const browserLocalProviders: ProviderInfo[] = [
  { id: 'native-huggingface', label: 'Browser-local Hugging Face', locality: 'local', models: [{ id: 'onnx-community/Qwen3.5-0.8B-ONNX', label: 'Qwen3.5 0.8B', efforts: ['off'] }] },
];

const approval: ApprovalView = {
  id: 'fixture-approval',
  chatId: chat.id,
  turnId: 'fixture-turn',
  tool: 'update_blocks',
  title: 'Update current journal',
  target: 'Thursday, Nov 5th, 2026',
  body: { kind: 'diff', before: 'Project notes', after: 'Project notes\n- Follow up with the design review' },
  warnings: ['This changes an existing block.'],
  createdAt: now,
};

const bannedApproval: ApprovalView = {
  id: 'fixture-banned',
  chatId: chat.id,
  turnId: 'fixture-turn',
  tool: 'banned_words',
  title: 'Review 2 blocks with banned words',
  target: 'the result of search_blocks',
  body: {
    kind: 'banned',
    items: [
      { id: '0', text: '- My bank is Monobank, card ends 4421', matches: ['bank'] },
      { id: '1', text: '- Passport renewal in March\n  where:: Kyiv', matches: ['/passport/'] },
    ],
  },
  warnings: ['Deny keeps a block from the model; Accept sends it. Abort stops this question and sends nothing more.'],
  createdAt: now,
  alwaysAsk: true,
};
const decisions: { id: string; decision: string; accepted?: readonly string[] }[] = [];

const user = { id: 'fixture-user', role: 'user' as const, ts: now - 28_000, parts: [{ type: 'text' as const, text: 'Summarize this page and add the next action.' }] };
const answer = {
  id: 'fixture-answer',
  role: 'assistant' as const,
  ts: now - 8_000,
  parts: [{ type: 'text' as const, text: 'I found one clear next action: review the design proposal and capture any decisions on this page.' }],
  meta: { provider: 'claude', model: 'opus', effort: 'high' as const },
};

function stateFor(which: FixtureState): ChatState {
  if (which === 'empty') return { chat, messages: [], busy: false, queue: [], lastSeq: 0, epoch };
  if (which === 'starting') return { chat, messages: [user], busy: true, queue: [], lastSeq: 0, epoch };
  if (which === 'complete') return { chat, messages: [user, answer], busy: false, queue: [], lastSeq: 0, epoch };
  if (which === 'review') return { chat, messages: [user], busy: true, queue: [], lastSeq: 0, epoch, approvals: [approval] };
  if (which === 'banned') return { chat, messages: [user], busy: true, queue: [], lastSeq: 0, epoch, approvals: [bannedApproval] };
  if (which === 'queued') {
    return {
      chat,
      messages: [user],
      busy: true,
      queue: [
        { id: 'queued-1', queuedAt: now, text: 'Turn the findings into a task list', providerId: 'claude', model: 'opus', effort: 'high', contextUuids: [] },
        { id: 'queued-2', queuedAt: now + 500, text: 'Find related project pages', providerId: 'claude', model: 'opus', effort: 'medium', contextUuids: [] },
      ],
      lastSeq: 0,
      epoch,
    };
  }
  return { chat, messages: [user], busy: true, queue: [], lastSeq: 0, epoch };
}

function event(seq: number, type: string, data: Record<string, unknown> = {}): BridgeEvent {
  return { seq, epoch, type, ts: now + seq * 100, turnId: 'fixture-turn', data };
}

function fixtureEvents(which: FixtureState): BridgeEvent[] {
  if (which === 'error') return [event(1, 'tool.start', { callId: 'read-1', name: 'reading', label: 'reading current page' }), event(2, 'tool.end', { callId: 'read-1', ok: true }), event(3, 'error', { message: 'The page could not be refreshed. Try again.' }), event(4, 'turn.end', { stopReason: 'error' })];
  if (which === 'working' || which === 'detailed' || which === 'queued') {
    return [
      event(1, 'thinking.delta'),
      event(2, 'tool.start', { callId: 'search-1', name: 'searching', label: 'searching pages "design"' }),
      event(3, 'tool.end', { callId: 'search-1', ok: true }),
      event(4, 'tool.start', { callId: 'read-1', name: 'reading', label: 'reading page "Thursday, Nov 5th, 2026"' }),
    ];
  }
  return [];
}

const listeners = new Set<(ev: BridgeEvent) => void>();
const fakeBridge = {
  mode: 'direct' as const,
  health: async () => ({ ok: true, version: 'fixture' }),
  agentStatus: async () => ({ supported: true, installed: true, loaded: true, state: 'running', pid: 4242, lastExit: null, bridgeHealthy: true }),
  agentAction: async () => ({ status: { supported: true, installed: true, loaded: true, state: 'running', pid: 4242, lastExit: null, bridgeHealthy: true }, scheduled: false, message: 'The bridge is restarting.' }),
  providers: async () => providers,
  chats: async () => (fixture === 'empty' ? [] : [chat]),
  chat: async () => stateFor(fixture),
  settings: async () => ({ graph: null, writable: false, autoApprove: { writes: false, edits: false, deletes: false } }),
  instructions: async () => ({ text: '', maxChars: 8_000, rules: 'Use the graph carefully.', rulesEdited: false, maxRules: 20_000, updatedAt: null, memoryPage: null }),
  saveInstructions: async (text: string) => ({ text, updatedAt: now }),
  saveRules: async (rules: string | null) => ({ rules: rules ?? 'Use the graph carefully.', rulesEdited: rules !== null }),
  cancel: async () => ({ cancelled: true }),
  decide: async (id: string, decision: string, _note?: string, accepted?: readonly string[]) => {
    decisions.push({ id, decision, ...(accepted ? { accepted } : {}) });
    return { ok: true };
  },
  inbox: async (): Promise<Job[]> => [],
  shareState: async () => ({ ask: false, unseen: 0, local: false }),
  subscribe: (_id: string, _after: number, onEvent: (ev: BridgeEvent) => void, onState: (state: ConnState) => void) => {
    listeners.add(onEvent);
    onState({ state: 'live', mode: 'direct' });
    const timer = window.setTimeout(() => fixtureEvents(fixture).forEach(onEvent), 20);
    return () => {
      listeners.delete(onEvent);
      window.clearTimeout(timer);
    };
  },
} as unknown as BridgeClient;

// The fixture has one browser-local option as well as Bridge options so the
// single picker exercises its real route switch without downloading a model.
const fakePluginEngine = {
  prepare: async () => undefined,
  providers: async () => browserLocalProviders,
  chats: async () => [],
  asBridgeClient: () => fakeBridge,
  nativeQwenStatus: () => 'not-prepared' as const,
  restartNativeQwen: async () => undefined,
};

const layout = JSON.stringify({ kind: 'group', id: 'fixture-group', tabs: [{ id: 'fixture-tab', chatId: fixture === 'empty' ? null : chat.id }], active: 'fixture-tab' });
let context: ContextPreferences = { leftMetadata: true, leftText: false, rightMetadata: true, rightText: false, rightCollapsed: false };
const prefs = {
  get: (): Prefs => ({ provider: 'claude', model: 'opus', includePage: true, context, activityDetail: fixture === 'detailed' ? 'detailed' : 'summary', appearance: { fontFamily: '', fontSize: 14, lightBackground: '', lightText: '', darkBackground: '', darkText: '' }, layout }),
  set: (patch: Partial<Prefs>) => {
    if (patch.context) context = patch.context;
  },
};
const editor: EditorPort = {
  openPage: () => undefined,
  openBlock: () => undefined,
  renamePage: async () => undefined,
  openExternal: () => undefined,
  openPluginSettings: () => undefined,
  currentPage: async () => ({ uuid: 'fixture-page', title: 'Thursday, Nov 5th, 2026', kind: 'page' }),
  rightSidebarPages: async () => [
    { uuid: '00000000-0000-4000-8000-000000000101', title: 'Open side page', collapsed: false },
    { uuid: '00000000-0000-4000-8000-000000000102', title: 'Collapsed side page', collapsed: true },
  ],
};

const panel = new Panel(root, {
  doc: document,
  bridge: fakeBridge,
  bridgeSetup: { platform: 'macos', terminal: 'Terminal', install: "bash '/plugin/scripts/install-macos.sh'", uninstall: "bash '/plugin/scripts/uninstall-macos.sh'" },
  bridgeProbe: async () => ({ state: 'online', url: 'http://127.0.0.1:47615' }),
  editor,
  prefs,
  pluginEngine: fakePluginEngine as unknown as PluginEngineChatClient,
  onClose: () => undefined,
});
panel.setCurrentPage({ uuid: 'fixture-page', title: 'Thursday, Nov 5th, 2026', kind: 'page' });
void panel.start().then(async () => {
  if (fixture === 'cancelling') root.querySelector<HTMLButtonElement>('.lsai-stop')?.click();
  // A new tab intentionally loads asynchronously. Do not let a screenshot race the empty-state
  // render just because Panel.start() itself has completed.
  const ready = (): void => {
    const selector = fixture === 'empty' ? '.lsai-empty' : fixture === 'review' || fixture === 'banned' ? '.lsai-card' : '.lsai-view';
    if (!root.querySelector(selector)) {
      window.requestAnimationFrame(ready);
      return;
    }
    window.requestAnimationFrame(() => {
      document.documentElement.dataset.uiReady = 'true';
    });
  };
  ready();
});

declare global {
  interface Window {
    __lsaiFixture?: { panel: Panel; dispatch: (ev: BridgeEvent) => void; decisions: typeof decisions };
  }
}

window.__lsaiFixture = { panel, dispatch: (ev) => listeners.forEach((listener) => listener(ev)), decisions };
