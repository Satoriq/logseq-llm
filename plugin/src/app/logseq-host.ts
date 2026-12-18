import { createLogseqBridgeClient, probeLogseqBridge, requestBridgeToken } from './logseq-bridge-client.ts';
import type { BridgeProbe } from './logseq-bridge-client.ts';
import {
  errorDocumentPath,
  fileExists,
  anyFileExists,
  findDesktopApi,
  homeFolder,
  loginServiceFiles,
} from './bridge-service/desktop-api.ts';
import { BridgeService } from './bridge-service/index.ts';
import { openWithSetupLink } from './bridge-service/linux-setup-link.ts';
import type { BridgeReport, BridgeSelfAction } from './bridge-service/types.ts';
import { BRIDGE_UPDATE_MESSAGE, BridgeUpdateNotice } from './bridge-update-notice.ts';
import { bridgeSetupCommands, pluginResourceResolver, SETUP_RESULT_FILE } from './bridge-setup.ts';
import type { BridgeSetupCommands } from './bridge-setup.ts';
import { readPluginSettings } from './plugin-shell-settings/index.ts';
import type { PluginSettings } from './plugin-shell-settings/index.ts';
import { ensurePluginPrivacySnapshotForGraph } from '../engine/privacy-store/index.ts';
import type { PluginPrivacySnapshot } from '../engine/privacy-store/index.ts';
import { copyText } from '../shared/dom/clipboard.ts';
import { wait } from '../shared/wait.ts';
import { isTokenRefused } from '../transport/bridge-client/bridge-error.ts';
import type { BridgeClient } from '../transport/bridge-client/index.ts';

/** What the plugin reads from Logseq itself, always as it is now. */

export function currentSettings(): PluginSettings {
  return readPluginSettings(logseq.settings);
}

export function currentBridgeClient(): BridgeClient | null {
  return createLogseqBridgeClient(currentSettings());
}

export function currentBridgeProbe(): Promise<BridgeProbe> {
  return probeLogseqBridge(currentSettings());
}

export function currentBridgeSetup(): BridgeSetupCommands {
  // `url` is missing from the plugin API's types; Logseq 2.0.4 puts the plugin's local folder there.
  const { url } = logseq.baseInfo as { url?: unknown };
  return bridgeSetupCommands(
    pluginResourceResolver(url, (resource) => logseq.resolveResourceFullUrl(resource)),
    globalThis.navigator?.platform,
    globalThis.navigator?.userAgent,
  );
}

export async function openErrorLogs(): Promise<void> {
  const api = findDesktopApi(globalThis.parent);
  const path = errorDocumentPath(globalThis.parent, currentBridgeSetup().platform);
  try {
    if (api && path && (await fileExists(api, path))) {
      const result: unknown = await api.openPath(path);
      if (!result) return;
    }
  } catch {
    // The file may be unavailable or have no associated editor.
  }
  void logseq.UI.showMsg(
    path
      ? 'Could not open Errors.md. Check that the updated Bridge has started and a Markdown editor is installed. File location · ' +
          path
      : 'Open Errors.md in the logs folder of your Bridge data directory.',
    'warning',
  );
}

async function bridgeReport(): Promise<BridgeReport> {
  const bridge = currentBridgeClient();
  if (!bridge) return 'refused';

  try {
    const [health, agent] = await Promise.all([bridge.health(), bridge.agentStatus()]);
    return { version: health.version ?? null, agent };
  } catch (error) {
    // An older Bridge runs fine without this answer.
    return isTokenRefused(error) ? 'refused' : { version: null, agent: null };
  }
}

async function controlBridge(action: BridgeSelfAction): Promise<void> {
  const isConfirmed = true;
  await currentBridgeClient()?.agentAction(action, isConfirmed);
}

async function readSetupResult(): Promise<string> {
  const response = await fetch(logseq.resolveResourceFullUrl(SETUP_RESULT_FILE), { cache: 'no-store' });
  return (await response.text()).trim();
}

/** The one-click buttons, where Logseq and this system can do them. Logseq's desktop API is on the parent page. */
export function createBridgeService(onChanged: () => void): BridgeService | undefined {
  const { serviceFiles, install, platform, terminal } = currentBridgeSetup();
  const desktopApi = findDesktopApi(globalThis.parent);
  if (!desktopApi || !serviceFiles || install === null) return undefined;

  const loginServices = loginServiceFiles(globalThis.parent, platform);
  const linuxLink = {
    api: desktopApi,
    home: homeFolder(globalThis.parent, platform),
    // Logseq's window asks the user before it opens a link that is not a web page.
    openLink: (url: string) => void globalThis.parent.open(url),
    wait,
  };
  return new BridgeService({
    files: serviceFiles,
    disableAutomaticStart: () => logseq.updateSettings({ bridgeAutoStart: false }),
    setupCommand: { platform, terminal, text: install },
    copyCommand: () => copyText(globalThis.parent.document, install),
    openApp: (path) => (platform === 'linux' ? openWithSetupLink(path, linuxLink) : desktopApi.openPath(path)),
    writeFile: (path, text) => desktopApi.writeFileBytes(path, new TextEncoder().encode(text)),
    readResult: readSetupResult,
    isInstalled: () => anyFileExists(desktopApi, loginServices),
    probe: currentBridgeProbe,
    report: bridgeReport,
    control: controlBridge,
    requestToken: (secret) => requestBridgeToken(currentSettings(), secret),
    // A changed token rebuilds the panel with its new connection.
    saveToken: (bridgeToken) => logseq.updateSettings({ bridgeToken }),
    notify: (message) => void logseq.UI.showMsg(message, 'success'),
    onChanged,
    wait,
  });
}

const UPDATE_NOTICE = { key: 'logseq-ai-bridge-update', timeoutMs: 0 } as const;

/**
 * Starts watching for a Bridge older than this plugin; returns how to stop. With the buttons it follows their
 * state, so a reinstall also ends the notice. Elsewhere it looks once, when the plugin starts.
 */
export function watchBridgeUpdate(service: BridgeService | undefined): () => void {
  const { key, timeoutMs: timeout } = UPDATE_NOTICE;
  const notice = new BridgeUpdateNotice({
    message: service ? BRIDGE_UPDATE_MESSAGE.withButtons : BRIDGE_UPDATE_MESSAGE.withCommands,
    show: (message) => void logseq.UI.showMsg(message, 'warning', { key, timeout }),
    close: () => logseq.UI.closeMsg(key),
  });

  if (!service) {
    void bridgeReport().then((report) => notice.update(report === 'refused' ? null : report.version));
    return () => notice.close();
  }

  const unsubscribe = service.subscribe(({ version }) => notice.update(version));
  void service.refresh();

  return () => {
    unsubscribe();
    notice.close();
  };
}

export async function activeGraphName(): Promise<string | null> {
  const graph = await logseq.App.getCurrentGraph().catch(() => null);
  return typeof graph?.name === 'string' && graph.name.trim() !== '' ? graph.name : null;
}

/** The block being typed in, true when Logseq only says that something is, false when nothing is. */
export async function editingState(): Promise<string | boolean> {
  const editing = await logseq.Editor.checkEditing();
  return typeof editing === 'string' ? editing : editing === true;
}

/** The graph's privacy lists; a graph opened for the first time gets the default ones. */
export function loadPrivacySnapshot(graph: string): Promise<PluginPrivacySnapshot> {
  return ensurePluginPrivacySnapshotForGraph(logseq.FileStorage, graph);
}
