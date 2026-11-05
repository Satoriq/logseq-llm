import '@logseq/libs';
import type { BlockEntity, SettingSchemaDesc } from '@logseq/libs/dist/LSPlugin';
import { BridgeClient } from './bridge';
import type { HttpResult, ProxyRequest } from './bridge';
import { mountPanel } from './host';
import type { Mount } from './host';
import css from './panel.css';
import { Panel } from './panel';
import { globalSchema, labelFor, OFF, settingsChanges } from './pluginsettings';
import type { GlobalSettings } from './pluginsettings';
import { prefStore } from './prefs';
import type { StoredPrefs } from './prefs';
import { APPS_CHAT_ID, INBOX_CHAT_ID, VOICE_CHAT_ID } from './types';
import type { BridgeEvent, EditorPort, PanelSide, ProviderInfo } from './types';

/** Plugin entry: settings, toolbar button, commands, and the panel inside Logseq's DOM. */

const SIDES: PanelSide[] = ['right', 'left', 'top', 'bottom'];
/** Connected apps' card events kept for a panel that opens later. */
const MAX_APP_EVENTS = 300;
/** A card younger than this opens the panel. Older ones come from the backlog. */
const FRESH_CARD_MS = 30_000;
/** @ai as a word, like mentionsAi in bridge/src/worker.ts. The bridge decides; this only keeps other edits from being reported. */
const MENTION_RE = /(^|[\s([{"'])@ai(?![\w@.-]*\w)/i;
/** How long after a change to look, and to look again while you're still in that block. */
const REPORT_WAIT_MS = 1500;

const SETTINGS: SettingSchemaDesc[] = [
  {
    key: 'bridgeUrl',
    type: 'string',
    default: 'http://127.0.0.1:47615',
    title: 'Bridge URL',
    description: 'Where the local bridge listens. Only http://127.0.0.1:<port> is accepted.',
  },
  {
    key: 'bridgeToken',
    type: 'string',
    default: '',
    title: 'Bridge token',
    description: 'Paste the output of:  node bin/logseq-ai-bridge.ts token',
  },
  {
    key: 'panelSide',
    type: 'enum',
    enumChoices: SIDES,
    enumPicker: 'select',
    default: 'right',
    title: 'Panel side',
    description: 'Right and left sit next to the page (the page gets narrower). Top and bottom float over the page.',
  },
  {
    key: 'panelSize',
    type: 'number',
    default: 420,
    title: 'Panel size (px)',
    description: 'Width for right/left, height for top/bottom. You can also drag the panel edge.',
  },
];

type Settings = {
  bridgeUrl?: string;
  bridgeToken?: string;
  panelSide?: string;
  panelSize?: number;
  panelOpen?: boolean;
} & StoredPrefs & GlobalSettings;

const CONNECTION_KEYS = ['bridgeUrl', 'bridgeToken'] as const;

function settings(): Settings {
  return (logseq.settings ?? {}) as Settings;
}

function side(): PanelSide {
  const s = settings().panelSide;
  return SIDES.includes(s as PanelSide) ? (s as PanelSide) : 'right';
}

function size(): number {
  const n = Number(settings().panelSize);
  return Number.isFinite(n) && n >= 260 && n <= 2000 ? Math.round(n) : 420;
}

/** The token only ever goes to 127.0.0.1. */
function bridgeClient(): BridgeClient | null {
  const s = settings();
  const url = (s.bridgeUrl ?? '').trim();
  const token = (s.bridgeToken ?? '').trim();
  if (!/^http:\/\/127\.0\.0\.1:\d{2,5}\/?$/.test(url) || token === '') return null;
  const proxy: ProxyRequest = async (o) => {
    try {
      const r = await logseq.Net.request<string>({
        url: o.url,
        method: o.method as 'GET' | 'POST',
        headers: o.headers,
        ...(o.body !== undefined ? { body: o.body } : {}),
        responseType: 'text',
        timeout: o.timeoutMs,
      });
      return { status: r.status, json: parse(await r.text()) } satisfies HttpResult;
    } catch (err) {
      const resp = (err as { response?: { status: number; text: () => Promise<string> } }).response;
      if (resp) return { status: resp.status, json: parse(await resp.text().catch(() => '')) };
      throw err;
    }
  };
  return new BridgeClient({ baseUrl: url, token, proxy });
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function blockText(b: BlockEntity | null | undefined): string {
  const anyB = b as (BlockEntity & { title?: string }) | null | undefined;
  return String(anyB?.title ?? anyB?.content ?? '');
}

function blockTitle(b: BlockEntity | null | undefined): string {
  return blockText(b).split('\n')[0] ?? '';
}

const editor: EditorPort = {
  openPage: (title) => logseq.App.pushState('page', { name: title }),
  openBlock: (uuid) => logseq.App.pushState('page', { name: uuid }),
  openExternal: (url) => void logseq.App.openExternalLink(url),
  openPluginSettings: () => logseq.showSettingsUI(),
  currentPage: async () => {
    const p = (await logseq.Editor.getCurrentPage()) as (Record<string, unknown> & { uuid?: string }) | null;
    if (!p?.uuid) return null;
    // getCurrentPage returns a block when you've zoomed into one.
    const kind = p.page ? 'block' : 'page';
    const title = kind === 'block' ? blockTitle(p as unknown as BlockEntity) : String(p.title ?? p.originalName ?? p.name ?? '');
    return { uuid: String(p.uuid), title, kind };
  },
};

export async function main(): Promise<void> {
  logseq.useSettingsSchema([...SETTINGS, ...globalSchema([])]);
  const doc = parent.document; // Logseq's page (the plugin iframe itself stays hidden)
  logseq.provideStyle({ key: 'lsai-panel', style: css });

  let mount: Mount | null = null;
  let panel: Panel | null = null;

  // Cards from connected apps reach the panel whichever chat it shows. Following them all the
  // time is also what tells the bridge a card can be seen, even with the panel closed.
  let stopApps: (() => void) | null = null;
  const appEvents: BridgeEvent[] = [];
  const onAppEvent = (ev: BridgeEvent): void => {
    if (!ev.type.startsWith('approval.')) return;
    appEvents.push(ev);
    if (appEvents.length > MAX_APP_EVENTS) appEvents.shift();
    panel?.appEvent(ev);
    // The backlog replays old cards on every start, and those shouldn't pop the panel open.
    if (ev.type === 'approval.request' && ev.data.auto !== true && Date.now() - ev.ts < FRESH_CARD_MS) void open();
  };
  const watchApps = (): void => {
    stopApps?.();
    appEvents.length = 0;
    stopApps = bridgeClient()?.subscribe(APPS_CHAT_ID, 0, onAppEvent, () => undefined) ?? null;
  };

  // What you say to the voice helper opens the panel on the Voice chat. Following it all the
  // time also tells the bridge a card can be seen, before a tab is open.
  let stopVoice: (() => void) | null = null;
  const onVoiceEvent = (ev: BridgeEvent): void => {
    if (ev.type !== 'turn.start' || Date.now() - ev.ts > FRESH_CARD_MS) return;
    void open().then((p) => p.showChat(VOICE_CHAT_ID));
  };
  const watchVoice = (): void => {
    stopVoice?.();
    stopVoice = bridgeClient()?.subscribe(VOICE_CHAT_ID, 0, onVoiceEvent, () => undefined) ?? null;
  };

  // Drafts for what you wrote with @ai. A new one opens the panel; following them all the time
  // also means the list is right when you open it.
  let stopInbox: (() => void) | null = null;
  const onInboxEvent = (ev: BridgeEvent): void => {
    if (ev.type !== 'inbox.changed') return;
    void panel?.inboxChanged();
    if ((ev.data.state === 'draft' || ev.data.state === 'waiting') && Date.now() - ev.ts < FRESH_CARD_MS) void open();
  };
  const watchInbox = (): void => {
    stopInbox?.();
    const b = bridgeClient();
    stopInbox = b?.subscribe(INBOX_CHAT_ID, 0, onInboxEvent, () => undefined) ?? null;
    // What you wrote while nothing was listening. It waits in the Inbox for your Run.
    void b?.graphEvents({ scan: true }).catch(() => undefined);
  };

  // Blocks with @ai in them, by id. One you're still typing in waits, so a half-written request isn't sent.
  const changed = new Set<string>();
  let reportTimer: ReturnType<typeof setTimeout> | undefined;
  const report = async (): Promise<void> => {
    const editing = await logseq.Editor.checkEditing().catch(() => false);
    const ready = [...changed].filter((u) => u !== editing);
    for (const u of ready) changed.delete(u);
    if (ready.length > 0) void bridgeClient()?.graphEvents({ uuids: ready }).catch(() => undefined);
    if (changed.size > 0) reportTimer = setTimeout(() => void report(), REPORT_WAIT_MS);
  };
  logseq.DB.onChanged(({ blocks }) => {
    for (const b of blocks) if (b.uuid && MENTION_RE.test(blockText(b))) changed.add(b.uuid);
    if (changed.size === 0) return;
    clearTimeout(reportTimer);
    reportTimer = setTimeout(() => void report(), REPORT_WAIT_MS);
  });

  const prefs = prefStore(settings, (patch) => logseq.updateSettings(patch));

  // The settings page lists the models the bridge has, and shows what's in force: for @ai and
  // voice that's what the bridge holds. What it last showed tells your choices from its own.
  let models: ProviderInfo[] = [];
  let shown: GlobalSettings = {};
  const showSettings = async (): Promise<void> => {
    const b = bridgeClient();
    if (!b) return;
    try {
      const [providers, state] = await Promise.all([b.providers(), b.settings()]);
      models = providers;
      logseq.useSettingsSchema([...SETTINGS, ...globalSchema(providers)]);
      const label = (pick: { provider: string; model: string } | null | undefined): string | undefined => labelFor(providers, pick) ?? undefined;
      const p = prefs.get();
      shown = {
        ...(label(p) ? { defaultModel: label(p) as string } : {}),
        workerModel: state.worker ? (label(state.worker) ?? OFF) : OFF,
        consultModel: state.consult ? (label(state.consult) ?? OFF) : OFF,
        ...(label(state.voice) ? { voiceModel: label(state.voice) as string } : {}),
        workerWeb: state.workerWeb === true,
        autoWrites: state.autoApprove.writes,
        autoEdits: state.autoApprove.edits,
        autoDeletes: state.autoApprove.deletes,
        workerAutoWrites: state.workerAuto?.writes === true,
        workerAutoEdits: state.workerAuto?.edits === true,
        workerAutoDeletes: state.workerAuto?.deletes === true,
      };
      logseq.updateSettings(shown);
    } catch {
      // The bridge isn't up: the page keeps what it has until it is.
    }
  };
  const applySettings = (next: Settings): void => {
    const changes = settingsChanges(next, shown, models);
    for (const k of Object.keys(shown) as (keyof GlobalSettings)[]) if (next[k] !== undefined) Object.assign(shown, { [k]: next[k] });
    if (changes.defaultModel) {
      prefs.set(changes.defaultModel);
      panel?.defaultsChanged();
    }
    const b = bridgeClient();
    if (changes.worker !== undefined) void b?.saveWorker(changes.worker).catch(() => undefined);
    if (changes.voice) void b?.saveVoice(changes.voice).catch(() => undefined);
    if (changes.consult !== undefined) void b?.saveConsult(changes.consult).catch(() => undefined);
    if (changes.workerWeb !== undefined) void b?.saveWorkerWeb(changes.workerWeb).catch(() => undefined);
    if (changes.auto) void b?.saveAutoApprove(changes.auto).catch(() => undefined);
    if (changes.workerAuto) void b?.saveWorkerAuto(changes.workerAuto).catch(() => undefined);
  };

  const open = async (): Promise<Panel> => {
    if (!mount) {
      mount = mountPanel(doc, { side: side(), size: size(), onResize: (n) => logseq.updateSettings({ panelSize: n }) });
    }
    mount.setVisible(true);
    if (!panel) {
      panel = new Panel(mount.root, { doc, bridge: bridgeClient(), editor, prefs, onClose: () => close() });
      panel.setCurrentPage(await editor.currentPage().catch(() => null));
      void panel.start();
      for (const ev of appEvents) panel.appEvent(ev);
    }
    logseq.updateSettings({ panelOpen: true });
    return panel;
  };

  const close = (): void => {
    mount?.setVisible(false);
    logseq.updateSettings({ panelOpen: false });
  };

  const rebuild = async (): Promise<void> => {
    const wasOpen = mount !== null && settings().panelOpen !== false;
    panel?.destroy();
    mount?.destroy();
    panel = null;
    mount = null;
    watchApps();
    watchVoice();
    watchInbox();
    void showSettings();
    if (wasOpen) await open();
  };

  const toggle = async (): Promise<void> => {
    if (mount && !mount.root.classList.contains('lsai-hidden')) close();
    else (await open()).focus();
  };

  const pin = async (blocks: { uuid: string; title: string }[]): Promise<void> => {
    const p = await open();
    p.pinBlocks(blocks);
    p.focus();
  };

  logseq.provideModel({ lsaiToggle: () => void toggle() });
  logseq.App.registerUIItem('toolbar', {
    key: 'lsai-toggle',
    template: '<a class="button" data-on-click="lsaiToggle" title="Logseq AI"><span style="font-weight:700;font-size:12px;letter-spacing:.5px">AI</span></a>',
  });
  logseq.App.registerCommandPalette({ key: 'lsai-toggle', label: 'Logseq AI: Toggle panel', keybinding: { binding: 'mod+alt+a' } }, () => void toggle());
  logseq.App.registerCommandPalette({ key: 'lsai-ask-selection', label: 'Logseq AI: Ask about the selected blocks' }, async () => {
    const blocks = (await logseq.Editor.getSelectedBlocks()) ?? [];
    await pin(blocks.map((b) => ({ uuid: b.uuid, title: blockTitle(b) })));
  });
  logseq.Editor.registerBlockContextMenuItem('Ask Logseq AI about this block', async ({ uuid }) => {
    const b = await logseq.Editor.getBlock(uuid);
    await pin([{ uuid, title: blockTitle(b) }]);
  });
  logseq.Editor.registerSlashCommand('Ask Logseq AI', async ({ uuid }) => {
    const b = await logseq.Editor.getBlock(uuid);
    await logseq.Editor.exitEditingMode();
    await pin([{ uuid, title: blockTitle(b) }]);
  });

  logseq.App.onRouteChanged(async () => {
    panel?.setCurrentPage(await editor.currentPage().catch(() => null));
  });
  logseq.onSettingsChanged((next: Settings, prev: Settings) => {
    applySettings(next);
    // A new URL/token needs a new connection; side/size only move the panel (no chat reload).
    if (CONNECTION_KEYS.some((k) => next?.[k] !== prev?.[k])) void rebuild();
    else if (next?.panelSide !== prev?.panelSide || next?.panelSize !== prev?.panelSize) mount?.setSide(side(), size());
  });
  logseq.beforeunload(async () => {
    stopApps?.();
    stopVoice?.();
    stopInbox?.();
    clearTimeout(reportTimer);
    panel?.destroy();
    mount?.destroy();
    logseq.provideStyle({ key: 'lsai-panel', style: '' });
  });

  watchApps();
  watchVoice();
  watchInbox();
  void showSettings();
  if (settings().panelOpen) await open();
  console.info('[logseq-ai] ready; plugin origin =', globalThis.location.origin);
}
