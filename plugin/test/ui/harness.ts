import { convertPdfs } from '../../src/chat/pdf-attachment.ts';
import { onChatNotification, onContentLimit } from '../../src/chat/chat-view/limit-popup.ts';
import { limitReport } from '../../src/app/plugin-entry-constants.ts';
import { WarningLog, startWarningLog } from '../../src/shared/warning-log/index.ts';
import { parseBridgeEvent } from '../../../core/src/contracts/bridge-event-parser.ts';
import css from '../../src/styles/panel-theme.ts';
import { mountPanel } from '../../src/app/panel-mount/index.ts';
import { PANEL_MOUNT_CLASS, PANEL_MOUNT_STYLE } from '../../src/app/panel-mount/panel-mount-constants.ts';
import { Panel } from '../../src/panel/panel-shell/index';
import type { BridgeClient, CardAnswer, ChatSubscriber, ConnState } from '../../src/transport/bridge-client/index';
import type { BridgeSetupCommands } from '../../src/app/bridge-setup';
import type { DictationPort } from '../../src/chat/dictation-button/types';
import type { BridgeServiceAction, BridgeServiceSnapshot } from '../../src/app/bridge-service/types';
import { BridgeServiceCard } from '../../src/settings/bridge-service-card/index';
import { createBridgeServiceFixture } from './bridge-service-fixture';
import { ApiKeyCard } from '../../src/settings/api-key-settings/index';
import { NativeModelSettings } from '../../src/settings/native-model-settings/index';
import { NativePrivacySettings } from '../../src/settings/native-privacy-settings/index';
import type { PluginPrivacySnapshot } from '../../src/engine/privacy-store/index';
import { watchSettingsSection } from '../../src/settings/settings-section/index';
import { renderMarkdown } from '../../src/shared/markdown-renderer/index';
import { Inbox } from '../../src/chat/inbox-view/index';
import { ChangeCards } from '../../src/chat/approval-cards/index';
import { contextRing } from '../../src/shared/context-ring/index';
import { icon } from '../../src/shared/icon-library/index';
import type { LocalModelState, NativeModelStatus } from '../../src/settings/native-model-settings/index';
import type { PluginEngineChatClient } from '../../src/app/plugin-engine-chat-client';
import type {
  ApiKeyStatus,
  ApprovalView,
  BridgeAgentStatus,
  BridgeEvent,
  ChatMeta,
  ChatOptions,
  ChatState,
  CodexSource,
  CodexStatus,
  ContextPreferences,
  EditorPort,
  Job,
  Prefs,
  ProviderInfo,
  SettingsState,
} from '../../src/contracts/plugin-contracts';

type FixtureState =
  'empty' | 'starting' | 'working' | 'detailed' | 'review' | 'banned' | 'queued' | 'cancelling' | 'complete' | 'error';

onChatNotification((message) => {
  document.documentElement.dataset.chatPopup = message;
});
const query = new URLSearchParams(globalThis.location.search);
if (query.has('limitError')) {
  onContentLimit((message) => {
    document.documentElement.dataset.limitToast = limitReport(message);
  });
  const data = new Map<string, string>();
  startWarningLog(
    new WarningLog(
      {
        hasItem: async (key) => data.has(key),
        getItem: async (key) => data.get(key),
        setItem: async (key, value) => {
          data.set(key, value);
          document.documentElement.dataset.warningFile = key;
          document.documentElement.dataset.warningData = value;
        },
      },
      () => {
        throw new Error('warning log failed');
      },
    ),
    () => ({ settings: { bridgeToken: 'private-token' } }),
  );
}
const fixture = (query.get('state') ?? 'working') as FixtureState;
/** `share=3` makes the model unseen by 3 earlier messages; `shareLocal` adds #private notes; `shareFails` fails one answer. */
const shareUnseen = Number(query.get('share') ?? 0);
let shareFailures = query.has('shareFails') ? 1 : 0;
const shareAnswers: string[] = [];
/** What each Send asked the Bridge for; each one is accepted as queued behind the fixture's turn. */
const sentTurns: unknown[] = [];
const theme = query.get('theme') === 'light' ? 'light' : 'dark';
const wide = query.get('width') === 'wide';
/** `mic=blocked` adds the mic button, with a microphone of exact zeros: what macOS gives Logseq opened from the Dock. */
const blockedMicrophone = query.get('mic') === 'blocked';
/** `launcher=bridge` lets the fake Bridge build Logseq + Mic, `launcher=failing` makes it fail; else it predates it. */
const launcherMode = query.get('launcher');
const launcherSetUps: string[] = [];
/** `chatAuto=all` opens a chat saved with auto-approval on for every kind of change. */
const savedOptions: ChatOptions | undefined =
  query.get('chatAuto') === 'all' ? { auto: { writes: true, edits: true, deletes: true } } : undefined;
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
const chat: ChatMeta = {
  id: 'fixture-chat',
  title: 'Review current page',
  createdAt: now - 60_000,
  updatedAt: now,
  // A chat's settings come back with the model it last used.
  ...(savedOptions ? { provider: 'claude', model: 'opus', options: savedOptions } : {}),
};
let providerReads = 0;
const providers: ProviderInfo[] = [
  {
    id: 'claude',
    label: 'Claude',
    pdfInput: true,
    imageInput: true,
    locality: 'cloud',
    webSearch: true,
    models: [{ id: 'opus', label: 'Opus', efforts: ['auto', 'low', 'medium', 'high'] }],
  },
  {
    id: 'ollama',
    label: 'Ollama',
    locality: 'local',
    models: [{ id: 'gemma4:12b', label: 'gemma4:12b', efforts: ['auto', 'low', 'medium', 'high'] }],
  },
];
if (query.has('pdfModels')) {
  providers.push({
    id: 'codex',
    label: 'Codex',
    locality: 'cloud',
    imageInput: true,
    pdfInput: !query.has('legacyPdf'),
    models: [{ id: 'default', label: 'Codex default', efforts: ['auto'] }],
  });
}
const browserLocalProviders: ProviderInfo[] = [
  {
    id: 'native-huggingface',
    label: 'Browser-local Hugging Face',
    locality: 'local',
    models: [{ id: 'onnx-community/Qwen3.5-0.8B-ONNX', label: 'Qwen3.5 0.8B', efforts: ['off'] }],
  },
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

if (query.has('limitAction')) {
  approval.tool = query.get('limitAction')!;
  approval.alwaysAsk = true;
  approval.title = 'Continue this reply?';
  approval.target = 'Paid API request';
  approval.body = { kind: 'text', text: 'Paid API limit reached.' };
}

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
const decisions: { id: string; decision: string; note?: string; accepted?: readonly string[] }[] = [];

const user = {
  id: 'fixture-user',
  role: 'user' as const,
  ts: now - 28_000,
  parts: [{ type: 'text' as const, text: 'Summarize this page and add the next action.' }],
};
const answer = {
  id: 'fixture-answer',
  role: 'assistant' as const,
  ts: now - 8_000,
  parts: [
    {
      type: 'text' as const,
      text: 'I found one clear next action: review the design proposal and capture any decisions on this page.',
    },
  ],
  meta: { provider: 'claude', model: 'opus', effort: 'high' as const },
};

function stateFor(which: FixtureState): ChatState {
  if (which === 'empty') return { chat, messages: [], busy: false, queue: [], lastSeq: 0, epoch };
  if (which === 'starting') return { chat, messages: [user], busy: true, queue: [], lastSeq: 0, epoch };
  if (which === 'complete') return { chat, messages: [user, answer], busy: false, queue: [], lastSeq: 0, epoch };
  if (which === 'review') {
    return { chat, messages: [user], busy: true, queue: [], lastSeq: 0, epoch, approvals: [approval] };
  }
  if (which === 'banned') {
    return { chat, messages: [user], busy: true, queue: [], lastSeq: 0, epoch, approvals: [bannedApproval] };
  }
  if (which === 'queued') {
    return {
      chat,
      messages: [user],
      busy: true,
      queue: [
        {
          id: 'queued-1',
          queuedAt: now,
          text: 'Turn the findings into a task list',
          providerId: 'claude',
          model: 'opus',
          effort: 'high',
          contextUuids: [],
        },
        {
          id: 'queued-2',
          queuedAt: now + 500,
          text: 'Find related project pages',
          providerId: 'claude',
          model: 'opus',
          effort: 'medium',
          contextUuids: [],
        },
      ],
      lastSeq: 0,
      epoch,
    };
  }
  return { chat, messages: [user], busy: true, queue: [], lastSeq: 0, epoch };
}

/** A fixture event passes the same check as one from the Bridge, so a fixture can't drift from the contract. */
function event(seq: number, type: string, data: Record<string, unknown> = {}): BridgeEvent {
  const checked = parseBridgeEvent({ seq, epoch, type, ts: now + seq * 100, turnId: 'fixture-turn', data });
  if (!checked) throw new Error(`fixture event ${type} does not match the event contract`);
  return checked;
}

function fixtureEvents(which: FixtureState): BridgeEvent[] {
  if (query.has('receipt'))
    return [
      event(1, 'text.delta', { text: 'Ready' }),
      event(2, 'turn.end', { stopReason: 'end', usage: { inputTokens: 8745, outputTokens: 115, cacheWriteTokens: 0 } }),
    ];
  if (query.get('limitError') === 'lines') {
    return [
      event(1, 'notice', { message: 'Search reached the result limit of 50 lines. More matches are available.' }),
    ];
  }
  if (which === 'error') {
    return [
      event(1, 'tool.start', { callId: 'read-1', name: 'reading', label: 'reading current page' }),
      event(2, 'tool.end', { callId: 'read-1', ok: true }),
      event(3, 'error', {
        message: query.has('limitError')
          ? 'The context window limit was reached. Reduce attachments.'
          : 'The page could not be refreshed. Try again.',
      }),
      event(4, 'turn.end', { stopReason: 'error' }),
    ];
  }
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
const managedAgent: BridgeAgentStatus = {
  supported: true,
  installed: true,
  loaded: true,
  state: 'running',
  pid: 4242,
  lastExit: null,
  bridgeHealthy: true,
};
// The picked standalone CLI is missing, so the Engine dialog shows both Codex choices and the install commands.
let codexStatus: CodexStatus = {
  source: 'cli',
  picked: true,
  path: null,
  extension: { path: '/Applications/Fixture.app/codex', version: '26.5.1' },
  cli: null,
  install: ['npm install --global @openai/codex'],
};
const settingsState = (): SettingsState => ({
  graph: null,
  writable: false,
  autoApprove: { writes: false, edits: false, deletes: false },
  codex: codexStatus,
});
let claudeSource: 'desktop' | 'cli' | 'extra-12345678901234567890' = 'desktop';
const fakeBridge = {
  codexStatus: async () => ({ ...codexStatus, login: 'chatgpt' }),
  claudeStatus: async () => ({
    source: claudeSource,
    desktop: { path: '/desktop/claude', version: '2.1.347' },
    cli: { path: '/bin/claude', version: '2.1.317' },
    ...(query.has('extraSources')
      ? {
          'extra-12345678901234567890': {
            path: '/editor/claude',
            label: 'VS Code Insiders extension',
            version: '2.1.348',
          },
        }
      : {}),
    signedIn: claudeSource === 'desktop',
    plan: 'pro',
  }),
  saveClaudeSource: async (source: typeof claudeSource) => {
    claudeSource = source;
    return settingsState();
  },
  mode: 'direct' as const,
  health: async () => ({ ok: true, version: 'fixture' }),
  agentStatus: async () => managedAgent,
  agentAction: async () => ({ status: managedAgent, scheduled: false, message: 'The bridge is restarting.' }),
  microphoneLauncherStatus: async () => {
    if (!launcherMode) throw new Error('not found');
    return { supported: true, installed: false };
  },
  setUpMicrophoneLauncher: async () => {
    launcherSetUps.push('set up');
    if (launcherMode === 'failing') throw new Error('Logseq was not found at /Applications/Logseq.app.');
    return { dock: 'replaced' as const, app: '/Users/me/Applications/Logseq + Mic.app' };
  },
  providers: async () => {
    if (!query.has('newModel') || providerReads++ < (query.get('newModel') === 'later' ? 2 : 1)) return providers;
    return providers.map((provider) =>
      provider.id === 'ollama'
        ? { ...provider, models: [...provider.models, { id: 'fresh', label: 'Fresh', efforts: ['auto'] }] }
        : provider,
    );
  },
  chats: async () => (fixture === 'empty' ? [] : [chat]),
  createChat: async () => chat,
  chat: async () => stateFor(fixture),
  settings: async () => settingsState(),
  saveCodexSource: async (source: CodexSource) => {
    const found = source === 'extension' ? codexStatus.extension : codexStatus.cli;
    codexStatus = { ...codexStatus, source, picked: true, path: found?.path ?? null };
    return settingsState();
  },
  instructions: async () => ({
    text: '',
    maxChars: 8_000,
    rules: 'Use the graph carefully.',
    rulesEdited: false,
    maxRules: 20_000,
    updatedAt: null,
    memoryPage: null,
  }),
  saveInstructions: async (text: string) => ({ text, updatedAt: now }),
  saveRules: async (rules: string | null) => ({
    rules: rules ?? 'Use the graph carefully.',
    rulesEdited: rules !== null,
  }),
  cancel: async () => {
    if (query.has('failStop')) throw new Error('Stop unavailable');
    return { cancelled: true };
  },
  decide: async (id: string, decision: string, { accepted }: CardAnswer = {}) => {
    decisions.push({ id, decision, ...(accepted ? { accepted } : {}) });
    return { ok: true };
  },
  inbox: async (): Promise<Job[]> => [],
  preview: async () => ({
    model: 'Preview model',
    resumed: false,
    sections: [{ label: 'Global prompt', text: 'Use <safe> text.' }],
    warnings: [],
  }),
  prompt: async () => ({
    model: 'Receipt model',
    resumed: true,
    sections: [
      { label: 'System rules', text: 'a'.repeat(5468) },
      { label: 'AI Memory', text: 'a'.repeat(264) },
      { label: 'Provider instructions', text: 'a'.repeat(2416) },
      { label: 'Time and web', text: 'a'.repeat(68) },
      { label: 'Selected pages and blocks', text: 'a'.repeat(308) },
      { label: 'Retrieved notes', text: 'a'.repeat(2460) },
      { label: 'Message and attachments', text: 'a'.repeat(64) },
    ],
    warnings: [],
  }),
  send: async (_id: string, input: unknown) => {
    if (query.has('rejectSend')) throw new Error('Unknown model.');
    sentTurns.push(input);
    if (query.has('slowSend')) {
      await new Promise((resolve) => window.setTimeout(resolve, 5000));
      return { turnId: 'slow', queued: false, queuePosition: 0 };
    }
    return { turnId: `sent-${sentTurns.length}`, queued: true, queuePosition: sentTurns.length };
  },
  shareState: async () => ({ ask: shareUnseen > 0, unseen: shareUnseen, local: query.has('shareLocal') }),
  share: async (_id: string, provider: string, yes: boolean) => {
    if (shareFailures-- > 0) throw new Error('The bridge is offline.');
    shareAnswers.push(`${provider} ${yes ? 'yes' : 'no'}`);
  },
  subscribe: (_id: string, _after: number, { onEvent, onState }: ChatSubscriber) => {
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

const layout = JSON.stringify({
  kind: 'group',
  id: 'fixture-group',
  tabs: [{ id: 'fixture-tab', chatId: fixture === 'empty' ? null : chat.id }],
  active: 'fixture-tab',
});
let context: ContextPreferences = {
  leftMetadata: true,
  leftText: false,
  rightMetadata: true,
  rightText: false,
  rightCollapsed: false,
};
const prefs = {
  get: (): Prefs => ({
    provider: 'claude',
    model: 'opus',
    includePage: true,
    context,
    showTurnInspector: query.has('inspector'),
    activityDetail: fixture === 'detailed' ? 'detailed' : 'summary',
    appearance: { fontFamily: '', fontSize: 14, lightBackground: '', lightText: '', darkBackground: '', darkText: '' },
    layout,
  }),
  set: (patch: Partial<Prefs>) => {
    if (patch.context) context = patch.context;
  },
};
/** What rendered chips asked the editor to open, as "kind target". */
const editorCalls: string[] = [];

const editor: EditorPort = {
  openPage: (page) => editorCalls.push(`page ${page}`),
  openBlock: (uuid) => editorCalls.push(`block ${uuid}`),
  renamePage: async () => undefined,
  openExternal: (url) => editorCalls.push(`external ${url}`),
  openPluginSettings: () => undefined,
  currentPage: async () => ({ uuid: 'fixture-page', title: 'Thursday, Nov 5th, 2026', kind: 'page' }),
  rightSidebarPages: async () => [
    { uuid: '00000000-0000-4000-8000-000000000101', title: 'Open side page', collapsed: false },
    { uuid: '00000000-0000-4000-8000-000000000102', title: 'Collapsed side page', collapsed: true },
  ],
};

const bridgeSetup: BridgeSetupCommands = {
  platform: 'macos',
  terminal: 'Terminal',
  install: "bash '/plugin/scripts/install-macos.sh'",
  uninstall: "bash '/plugin/scripts/uninstall-macos.sh'",
  microphoneLauncher: "bash '/plugin/bridge/scripts/make-logseq-launcher-macos.sh'",
};

/** `?service=missing` gives the panel the one-click Bridge buttons, as on macOS; `&system=linux` those of Linux. */
const serviceState = query.get('service') as BridgeServiceSnapshot['state'] | null;
const bridgeService = createBridgeServiceFixture(serviceState ?? 'checking', query.get('system') === 'linux');

const dictation: DictationPort = {
  isInstalled: async () => true,
  prepare: async () => undefined,
  transcribe: async () => '',
  cancel: () => undefined,
};
if (blockedMicrophone) {
  // A stream nobody feeds: every sample is exactly zero.
  navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
}

const panel = new Panel(root, {
  doc: document,
  bridge: fakeBridge,
  bridgeSetup,
  bridgeControls: serviceState ? bridgeService.controls : undefined,
  bridgeProbe: async () => ({ state: 'online', url: 'http://127.0.0.1:47615' }),
  editor,
  prefs,
  pluginEngine: fakePluginEngine as unknown as PluginEngineChatClient,
  ...(blockedMicrophone ? { dictation } : {}),
  onClose: () => undefined,
});
panel.setCurrentPage({ uuid: 'fixture-page', title: 'Thursday, Nov 5th, 2026', kind: 'page' });
void panel.start().then(async () => {
  // A new tab intentionally loads asynchronously. Do not let a screenshot race the empty-state
  // render just because Panel.start() itself has completed.
  const ready = (): void => {
    const selector =
      fixture === 'empty' ? '.lsai-empty' : fixture === 'review' || fixture === 'banned' ? '.lsai-card' : '.lsai-view';
    if (!root.querySelector(selector)) {
      window.requestAnimationFrame(ready);
      return;
    }
    if (fixture === 'cancelling') {
      // Stop only exists for a running reply, so press it once the chat has loaded.
      const stop = root.querySelector<HTMLButtonElement>('.lsai-stop');
      if (!stop || stop.hidden) {
        window.requestAnimationFrame(ready);
        return;
      }
      stop.click();
    }
    window.requestAnimationFrame(() => {
      document.documentElement.dataset.uiReady = 'true';
    });
  };
  ready();
});

declare global {
  interface Window {
    __lsaiFixture?: {
      panel: Panel;
      dispatch: (raw: unknown) => void;
      decisions: typeof decisions;
      shareAnswers: typeof shareAnswers;
      convertPdfs: typeof convertPdfs;
      sentTurns: typeof sentTurns;
      launcherSetUps: typeof launcherSetUps;
      inspectPanelMount: () => {
        initial: { parent: string; className: string; role: string | null; label: string | null; size: string };
        hidden: { className: string; pageOpenRight: boolean };
        top: { parent: string; className: string; size: string };
        destroyed: { parent: string | null; pageOpenRight: boolean; pageSize: string };
      };
      serviceActions: BridgeServiceAction[];
      finishService: (change: Partial<BridgeServiceSnapshot>) => void;
      openBridgeServiceCard: () => void;
      openApiKeyCard: (scenario: ApiKeyCardScenario) => void;
      openNativeModelCard: () => void;
      showNativeModelState: (state: NativeModelCardState) => void;
      openPrivacyCard: (scenario: PrivacyCardScenario) => void;
      privacySaves: unknown[];
      inspectSettingsSection: () => Promise<SettingsSectionInspection>;
      showMarkdown: (markdown: string) => void;
      showGraphics: () => void;
      editorCalls: string[];
      openInbox: () => Promise<void>;
      inboxEvents: string[];
      openApprovalCards: () => void;
      approvalCardEvent: (type: string, data: Record<string, unknown>) => boolean;
      approvalCardCalls: { applyWaiting: () => boolean; focus: (id: string) => boolean; drop: (id: string) => void };
      approvalCardLog: string[];
    };
  }
}

function inspectPanelMount(): {
  initial: { parent: string; className: string; role: string | null; label: string | null; size: string };
  hidden: { className: string; pageOpenRight: boolean };
  top: { parent: string; className: string; size: string };
  destroyed: { parent: string | null; pageOpenRight: boolean; pageSize: string };
} {
  const testDocument = document.implementation.createHTMLDocument('Panel mount fixture');
  const container = testDocument.createElement('div');
  container.id = 'app-container';
  testDocument.body.appendChild(container);
  const mount = mountPanel(testDocument, { side: 'right', size: 320, onResize: () => undefined });
  const initial = {
    parent: mount.root.parentElement?.id ?? '',
    className: mount.root.className,
    role: mount.root.getAttribute('role'),
    label: mount.root.getAttribute('aria-label'),
    size: mount.root.style.getPropertyValue(PANEL_MOUNT_STYLE.size),
  };
  mount.setVisible(false);
  const hidden = {
    className: mount.root.className,
    pageOpenRight: testDocument.documentElement.classList.contains(PANEL_MOUNT_CLASS.openRight),
  };
  mount.setSide('top', 410);
  const top = {
    parent: mount.root.parentElement?.tagName ?? '',
    className: mount.root.className,
    size: mount.root.style.getPropertyValue(PANEL_MOUNT_STYLE.size),
  };
  mount.destroy();
  return {
    initial,
    hidden,
    top,
    destroyed: {
      parent: mount.root.parentElement?.tagName ?? null,
      pageOpenRight: testDocument.documentElement.classList.contains(PANEL_MOUNT_CLASS.openRight),
      pageSize: testDocument.documentElement.style.getPropertyValue(PANEL_MOUNT_STYLE.pageOffset),
    },
  };
}

function openBridgeServiceCard(): void {
  const card = new BridgeServiceCard({
    doc: document,
    service: bridgeService.controls,
    look: 'settings',
    openErrorLogs: () => {
      document.documentElement.dataset.openedLogs = 'yes';
    },
  });
  card.root.dataset.fixture = 'bridge-service-card';
  document.body.append(card.root);
}

/**
 * The API-keys card from Logseq's settings page. `saved` lists one key that is set and one that is not; Save
 * and Remove succeed. `failing` lists the same keys, but Save and Remove fail. The others fail the list call.
 */
type ApiKeyCardScenario = 'no-bridge' | 'saved' | 'failing' | 'unencrypted' | 'outdated-bridge' | 'offline-bridge';

const apiKeys: ApiKeyStatus[] = (
  [
    ['anthropic', 'Anthropic', 'https://console.anthropic.com/settings/keys', true],
    ['openai', 'OpenAI', 'https://platform.openai.com/api-keys', false],
  ] as const
).map(([id, name, keysPage, set]) => ({ id, label: name, keysPage, set }));

function apiKeyListFor(scenario: ApiKeyCardScenario): (() => Promise<ApiKeyStatus[]>) | null {
  if (scenario === 'no-bridge') return null;
  if (scenario === 'outdated-bridge') return async () => Promise.reject(new Error('404 Not found'));
  if (scenario === 'offline-bridge') return async () => Promise.reject(new TypeError('Failed to fetch'));
  return async () => apiKeys;
}

function openApiKeyCard(scenario: ApiKeyCardScenario): void {
  const isFailing = scenario === 'failing';
  const card = new ApiKeyCard(document, {
    list: apiKeyListFor(scenario),
    save: async (id) =>
      isFailing
        ? Promise.reject(new Error('The Keychain is locked.'))
        : apiKeys.map((key) => (key.id === id ? { ...key, set: true, unencrypted: scenario === 'unencrypted' } : key)),
    remove: async (id) =>
      isFailing ? Promise.reject(new Error('')) : apiKeys.map((key) => (key.id === id ? { ...key, set: false } : key)),
    openLink: (url) => decisions.push({ id: url, decision: 'open-link' }),
  });
  card.root.dataset.fixture = 'api-key-card';
  document.querySelector('[data-fixture="api-key-card"]')?.remove();
  document.body.append(card.root);
}

/** The browser-local models card: the chat-model checklist and the note-search index. */
type NativeModelCardState = {
  rag: NativeModelStatus['rag'];
  models: Record<string, LocalModelState>;
};

const nativeModelListeners = {
  status: new Set<(status: NativeModelStatus) => void>(),
  models: new Set<(states: ReadonlyMap<string, LocalModelState>) => void>(),
};

function openNativeModelCard(): void {
  const record = (decision: string) => (id: string) => decisions.push({ id, decision });
  const card = new NativeModelSettings(document, {
    subscribe: (listener) => {
      nativeModelListeners.status.add(listener);
      return () => nativeModelListeners.status.delete(listener);
    },
    buildRag: async () => {
      decisions.push({ id: 'rag', decision: 'build' });
    },
    reinstallRag: async () => {
      decisions.push({ id: 'rag', decision: 'reinstall' });
    },
    models: ['missing', 'installed', 'partial', 'installing', 'removing', 'error'].map((id, index) => ({
      id: `fixture/${id}-model`,
      label: `Model ${id}`,
      note: `Note ${index}`,
      bytes: (index + 1) * 700_000_000,
    })),
    subscribeModels: (listener) => {
      nativeModelListeners.models.add(listener);
      return () => nativeModelListeners.models.delete(listener);
    },
    install: record('install'),
    cancel: record('cancel'),
    remove: record('remove'),
  });
  card.root.dataset.fixture = 'native-model-card';
  document.querySelector('[data-fixture="native-model-card"]')?.remove();
  document.body.append(card.root);
}

function showNativeModelState(state: NativeModelCardState): void {
  const status: NativeModelStatus = { chat: state.rag, rag: state.rag };
  nativeModelListeners.status.forEach((listener) => listener(status));
  const models = new Map(Object.entries(state.models).map(([id, value]) => [`fixture/${id}-model`, value]));
  nativeModelListeners.models.forEach((listener) => listener(models));
}

/**
 * The privacy-rules card for the graph "Demo", over an in-memory policy. `save-fails` and `graph-changed`
 * load normally, then fail every save: the first with a blank error, the second because the active graph moved on.
 */
type PrivacyCardScenario = 'loaded' | 'private-off' | 'load-fails' | 'save-fails' | 'graph-changed';

const privacySaves: unknown[] = [];

function openPrivacyCard(scenario: PrivacyCardScenario): void {
  let snapshot: PluginPrivacySnapshot = {
    version: 3,
    graph: 'Demo',
    updatedAt: now,
    staticRules: { deny: ['#secret'], allow: [] },
    pills: {
      local: scenario === 'private-off' ? ['#journal'] : ['#private', '#journal'],
      cloud: ['work'],
      none: [],
    },
    bannedWords: ['password'],
  };
  const card = new NativePrivacySettings(document, 'Demo', {
    activeGraph: async () => (scenario === 'graph-changed' ? 'Other' : 'Demo'),
    loadPolicy: async () =>
      scenario === 'load-fails' ? Promise.reject(new Error('Plugin storage is unavailable.')) : snapshot,
    updatePolicy: async (_graph, update) => {
      if (scenario === 'save-fails') throw new Error(' ');
      const edited = await update(snapshot);
      privacySaves.push(edited);
      snapshot = { ...snapshot, ...edited, updatedAt: snapshot.updatedAt + 1 };
      return snapshot;
    },
  });
  card.root.dataset.fixture = 'privacy-card';
  document.querySelector('[data-fixture="privacy-card"]')?.remove();
  document.body.append(card.root);
}

/** Where the watched card is after each step: shown for which graph, and how many cards were destroyed. */
type SettingsSectionStep = { shownFor: string | null; isAfterHeading: boolean; destroyed: number };
type SettingsSectionInspection = Record<
  'opened' | 'rerendered' | 'graphChanged' | 'noGraph' | 'stopped',
  SettingsSectionStep
>;

async function inspectSettingsSection(): Promise<SettingsSectionInspection> {
  const testDocument = document.implementation.createHTMLDocument('Settings section fixture');
  const page = testDocument.createElement('div');
  page.className = 'cp__plugins-settings-inner';
  testDocument.body.append(page);
  const addHeading = (): HTMLElement => {
    const heading = testDocument.createElement('div');
    heading.dataset.key = 'headingFixture';
    page.append(heading);
    return heading;
  };
  let heading = addHeading();
  let graph: string | null = 'Demo';
  let destroyed = 0;
  const section = watchSettingsSection({
    doc: testDocument,
    headingKey: 'headingFixture',
    identity: async () => graph,
    create: (shownGraph) => {
      const root = testDocument.createElement('section');
      root.dataset.graph = shownGraph;
      return {
        root,
        destroy: () => {
          destroyed += 1;
        },
      };
    },
  });
  const nextFrame = async (): Promise<void> =>
    new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  const step = (): SettingsSectionStep => {
    const card = page.querySelector('section');
    return {
      shownFor: card?.dataset.graph ?? null,
      isAfterHeading: card !== null && heading.nextElementSibling === card,
      destroyed,
    };
  };
  await nextFrame();
  const opened = step();
  // Logseq re-renders the settings page: our card and the old heading are gone, a new heading appears.
  page.replaceChildren();
  heading = addHeading();
  await nextFrame();
  const rerendered = step();
  graph = 'Other';
  section.remount();
  await nextFrame();
  const graphChanged = step();
  graph = null;
  section.remount();
  await nextFrame();
  const noGraph = step();
  graph = 'Demo';
  section.remount();
  await nextFrame();
  // A plugin reload: Logseq re-renders the page, which queues a check, and the plugin stops before that frame.
  page.append(testDocument.createElement('p'));
  await Promise.resolve();
  section.stop();
  await nextFrame();
  return { opened, rerendered, graphChanged, noGraph, stopped: step() };
}

function showFixture(name: string, children: Node[]): void {
  document.querySelector(`[data-fixture="${name}"]`)?.remove();
  const container = document.createElement('div');
  container.dataset.fixture = name;
  container.append(...children);
  document.body.append(container);
}

/** Model output rendered the way chat messages render it. */
function showMarkdown(markdown: string): void {
  showFixture('markdown', [renderMarkdown({ doc: document, editor }, markdown)]);
}

/** The shared SVG graphics: two icons and the context ring at empty, filling and full. */
function showGraphics(): void {
  showFixture('graphics', [
    icon(document, 'plus'),
    icon(document, 'close', 12),
    contextRing(document, null),
    contextRing(document, { used: 60, window: 100 }, 18),
    contextRing(document, { used: 95, window: 100 }),
  ]);
}

/** One @ai request in each state the Inbox shows, plus an old-style card and a failing decision. */
const inboxJob = (id: string, state: Job['state'], extra: Partial<Job> = {}): Job => ({
  id,
  block: `00000000-0000-4000-8000-0000000002${id.slice(-2)}`,
  page: 'Inbox page',
  text: `  Request   ${id}\n  with spacing `,
  state,
  ...extra,
});

const inboxJobs: Job[] = [
  inboxJob('job-01', 'queued', { chatId: 'chat-q' }),
  inboxJob('job-02', 'working', { chatId: 'chat-w' }),
  inboxJob('job-03', 'applying'),
  inboxJob('job-04', 'backlog', { page: '' }),
  inboxJob('job-05', 'failed', { note: 'The model stopped early.' }),
  inboxJob('job-06', 'draft', {
    chatId: 'chat-d',
    reply: 'A **draft** reply with [[Some page]].',
    warnings: ['It mentions a hidden page.', 'It is long.'],
  }),
  inboxJob('job-07', 'draft', { reply: 'A failing draft.' }),
  inboxJob('job-08', 'working', { chatId: 'chat-c', card: { ...approval, id: 'inbox-card' } }),
];

/** What the Inbox asked of the panel: list changes, collapsing, chats to open. */
const inboxEvents: string[] = [];

async function openInbox(): Promise<void> {
  let jobs = inboxJobs;
  let unavailable = false;
  const inboxBridge = {
    inbox: async () => {
      if (unavailable) throw new Error('Offline');
      return jobs;
    },
    decideInbox: async (id: string, decision: string) => {
      decisions.push({ id, decision });
      if (id === 'job-07') throw new Error('The Bridge could not save the reply.');
      jobs = jobs.filter((job) => job.id !== id);
      return jobs;
    },
    decide: async () => ({ ok: true }),
  } as unknown as BridgeClient;
  const inbox = new Inbox({
    doc: document,
    bridge: () => inboxBridge,
    editor,
    openChat: (id) => inboxEvents.push(`open ${id}`),
    onChange: () => inboxEvents.push('changed'),
    onWarning: (message) => inboxEvents.push(message),
    closed: () => false,
    setClosed: (closed) => inboxEvents.push(`closed ${String(closed)}`),
  });
  inbox.root.dataset.fixture = 'inbox';
  document.querySelector('[data-fixture="inbox"]')?.remove();
  document.body.append(inbox.root);
  await inbox.refresh();
  if (query.has('failRefresh')) {
    unavailable = true;
    await inbox.refresh();
  }
}

/** Every card kind in two groups: what each shows, how it answers, and how each outcome reads. */
const approvalCardLog: string[] = [];
let approvalCards: ChangeCards | null = null;
let approvalCardHost: HTMLElement | null = null;

const card = (id: string, title: string, extra: Partial<ApprovalView> = {}): ApprovalView => ({
  ...approval,
  ...extra,
  id,
  title,
});
const textBody = (kind: 'blocks' | 'remove' | 'text', text: string): ApprovalView['body'] => ({ kind, text });
const bannedItem = (id: string, text: string, matches: string[]) => ({ id, text, matches });

const approvalCardViews: [group: 'first' | 'second', view: ApprovalView][] = [
  ['first', card('card-diff', approval.title)],
  [
    'first',
    card('card-batch', 'Update 2 blocks', {
      body: {
        kind: 'diffs',
        items: [
          { before: 'one', after: 'one!' },
          { before: 'two', after: 'two!' },
        ],
      },
      warnings: [],
    }),
  ],
  [
    'first',
    card('card-blocks', 'Add 3 blocks', {
      tool: 'add_blocks',
      body: textBody('blocks', '- first\n  - nested\n      - deeper\nplain line'),
      alwaysAsk: true,
    }),
  ],
  ['first', card('card-remove', 'Delete 1 block', { tool: 'remove_blocks', body: textBody('remove', '- old') })],
  ['first', card('card-text', 'Rename a page', { tool: 'rename_page', body: textBody('text', 'Old → New') })],
  [
    'second',
    card('card-consult', 'Ask the cloud model', {
      tool: 'consult_cloud',
      body: textBody('text', 'What is the capital of Ukraine?'),
      warnings: [],
    }),
  ],
  [
    'second',
    card('card-banned-one', 'Review 1 block with banned words', {
      ...bannedApproval,
      body: { kind: 'banned', items: [bannedItem('b0', '- bank', ['bank'])] },
    }),
  ],
  ['second', { ...bannedApproval, id: 'card-banned-two' }],
  [
    'second',
    card('card-auto', 'Delete 2 pages', {
      tool: 'remove_pages',
      body: textBody('remove', '- A\n- B'),
      auto: true,
      graceMs: 3000,
    }),
  ],
  [
    'second',
    card('card-memory', 'Remember', {
      tool: 'remember',
      body: textBody('text', 'Likes short answers'),
      warnings: [],
      auto: true,
      undoable: true,
    }),
  ],
  ['second', card('card-fail', 'Update a failing block', { warnings: [] })],
];

function openApprovalCards(): void {
  const host = document.createElement('div');
  host.dataset.fixture = 'approval-cards';
  const groups = { first: document.createElement('div'), second: document.createElement('div') };
  host.append(groups.first, groups.second);
  document.querySelector('[data-fixture="approval-cards"]')?.remove();
  document.body.append(host);
  approvalCardHost = host;
  const cardsBridge = {
    decide: async (id: string, decision: string, { note, accepted }: CardAnswer = {}) => {
      decisions.push({ id, decision, ...(note === undefined ? {} : { note }), ...(accepted ? { accepted } : {}) });
      if (id === 'card-fail') throw new Error('The Bridge went away.');
      return { ok: true };
    },
    undoChange: async (id: string) => {
      undoCount += 1;
      if (undoCount === 1) throw new Error('This memory was changed since.');
      decisions.push({ id, decision: 'undo' });
      return { ok: true };
    },
  } as unknown as BridgeClient;
  let undoCount = 0;
  approvalCards = new ChangeCards({
    doc: document,
    bridge: () => cardsBridge,
    onChange: () => approvalCardLog.push('changed'),
    onPendingChange: (pending) =>
      approvalCardLog.push(
        pending.map((item) => `${item.id}:${item.kind}:${item.state}:${String(item.reviewable)}`).join(','),
      ),
    dismissFinished: true,
  });
  for (const [group, view] of approvalCardViews) approvalCards.show(view, groups[group]);
}

function approvalCardEvent(type: string, data: Record<string, unknown>): boolean {
  const host = approvalCardHost;
  const checked = parseBridgeEvent({ seq: 1, epoch, type, ts: now, turnId: 'fixture-turn', data });
  if (!checked || !approvalCards || !host) return false;
  return approvalCards.onEvent(checked, () => host);
}

const approvalCardCalls = {
  applyWaiting: () => approvalCards?.applyWaiting() ?? false,
  focus: (id: string) => approvalCards?.focusCard(id) ?? false,
  drop: (id: string) => approvalCards?.removeFinished(id),
};

window.__lsaiFixture = {
  panel,
  dispatch: (raw) => {
    // A fixture event takes the panel's real path: checked at the boundary, then delivered.
    const checked = parseBridgeEvent(raw);
    if (checked) listeners.forEach((listener) => listener(checked));
  },
  decisions,
  shareAnswers,
  convertPdfs,
  sentTurns,
  inspectPanelMount,
  serviceActions: bridgeService.actions,
  finishService: (change) => bridgeService.show({ running: null, ...change }),
  openBridgeServiceCard,
  openApiKeyCard,
  openNativeModelCard,
  showNativeModelState,
  openPrivacyCard,
  privacySaves,
  inspectSettingsSection,
  showMarkdown,
  showGraphics,
  editorCalls,
  launcherSetUps,
  openInbox,
  inboxEvents,
  openApprovalCards,
  approvalCardEvent,
  approvalCardCalls,
  approvalCardLog,
};
