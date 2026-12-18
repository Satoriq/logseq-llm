import { recordWarning } from '../shared/warning-log/index.ts';
import type { BlockEntity } from '@logseq/libs/dist/LSPlugin';
import { errorMessage } from '../../../core/src/shared/errors.ts';
import { formatGpuProbe } from '../engine/gpu/index.ts';
import { NATIVE_CHAT_MODELS } from '../engine/gpu/native-huggingface-runtime.ts';
import { nativeModelDownloadBytes } from '../engine/gpu/native-model-manifests.ts';
import { NativeHuggingFaceChat } from '../engine/native-huggingface-chat.ts';
import { nativeSpeechModel, NATIVE_SPEECH_MODELS } from '../engine/speech/speech-models.ts';
import { watchApiKeySettings } from '../settings/api-key-settings/index.ts';
import type { ApiKeySettingsOptions } from '../settings/api-key-settings/index.ts';
import { watchBridgeServiceSettings } from '../settings/bridge-service-card/index.ts';
import { watchNativeModelSettings } from '../settings/native-model-settings/index.ts';
import type { LocalModelInfo, NativeModelSettingsOptions } from '../settings/native-model-settings/types.ts';
import { watchNativePrivacy } from '../settings/native-privacy-settings/index.ts';
import { prefStore } from '../settings/persisted-preferences/index.ts';
import type { PanelDeps } from '../panel/panel-shell/types.ts';
import { createLogger } from '../shared/logger.ts';
import { AiMentions } from './ai-mentions.ts';
import { BridgeChannels } from './bridge-channels.ts';
import { BridgeNoteSearch } from './bridge-note-search.ts';
import { NOTE_INDEX_STATUS } from './browser-local/browser-local-constants.ts';
import { createSpeechSession, dictationPort } from './browser-local/dictation.ts';
import { createEngineChatClient } from './browser-local/engine-chat.ts';
import { GpuWorkerSlot } from './browser-local/gpu-worker-slot.ts';
import { LocalModels } from './browser-local/local-models.ts';
import { ModelStatusBoard } from './browser-local/model-status.ts';
import { NoteIndex } from './browser-local/note-index.ts';
import { GraphPrivacy } from './graph-privacy.ts';
import { createLogseqBridgeClient } from './logseq-bridge-client.ts';
import { logseqEditor } from './logseq-editor-port.ts';
import {
  createBridgeService,
  currentBridgeClient,
  currentBridgeProbe,
  currentBridgeSetup,
  openErrorLogs,
  currentSettings,
  watchBridgeUpdate,
} from './logseq-host.ts';
import { PanelHost } from './panel-host.ts';
import { GPU_CHECK_MESSAGE } from './plugin-entry-constants.ts';
import type { PluginSettings } from './plugin-shell-settings/index.ts';
import { SettingsSync } from './settings-sync.ts';
import { logseqTermsGate } from './terms-notice/logseq-terms-gate.ts';

const CONNECTION_KEYS = ['bridgeUrl', 'bridgeToken'] as const;
const PLACEMENT_KEYS = ['panelSide', 'panelSize'] as const;
const SETTINGS_SECOND_REFRESH_MS = 2_000;
const MODEL_LABEL_DETAILS = / · .*$/u;

const nativeLog = createLogger('native');

function modelInfo({ id, label, note }: Omit<LocalModelInfo, 'bytes'>): LocalModelInfo {
  return { id, label: label.replace(MODEL_LABEL_DETAILS, ''), note, bytes: nativeModelDownloadBytes(id) };
}

/** The running plugin: makes its parts, connects them, and passes Logseq's events on to them. */
export class PluginApp {
  readonly #document: Document;
  readonly #listeners = new AbortController();
  #settingsTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #gpu = new GpuWorkerSlot();
  readonly #status = new ModelStatusBoard();
  readonly #noteIndex = new NoteIndex(this.#gpu, this.#status);
  readonly #speech = createSpeechSession(this.#gpu);
  readonly #localChat = new NativeHuggingFaceChat({
    worker: this.#gpu.get,
    resetWorker: () => this.#gpu.reset('native Qwen requested a fresh WebGPU worker'),
    retrieve: async (query) => (await this.#noteIndex.forActiveGraph()).rag.context(query),
  });
  readonly #localModels = new LocalModels({
    unload: (id) => (nativeSpeechModel(id) ? this.#speech.release() : this.#localChat.unload(id)),
    onInstalledChange: () => {
      void this.#host.panel?.localModelsChanged();
      void this.#settings.show();
    },
  });
  readonly #engineChat = createEngineChatClient({
    chat: this.#localChat,
    localModels: this.#localModels,
    status: this.#status,
  });
  readonly #privacy = new GraphPrivacy({
    applyWhenIdle: (write) => this.#engineChat.updatePrivacy(write),
    onChanged: () => this.#dropGraphState(),
  });
  readonly #bridgeSearch = new BridgeNoteSearch(this.#noteIndex, this.#privacy.syncToBridge);
  readonly #ai = new AiMentions({
    chat: this.#localChat,
    localModels: this.#localModels,
    noteIndex: this.#noteIndex,
    bridgeSearch: this.#bridgeSearch,
    syncPrivacy: this.#privacy.syncToBridge,
    providers: () => this.#settings.providers,
  });
  readonly #prefs = prefStore(currentSettings, (patch) => logseq.updateSettings(patch));
  readonly #settings = new SettingsSync({
    prefs: this.#prefs,
    localProviders: () => this.#engineChat.providers(),
    panel: () => this.#host.panel,
    onBridgeSettings: () => void this.#ai.syncBridgeSettings(),
  });
  /** Kept for the whole session, so an installation goes on while the panel is closed or rebuilt. */
  readonly #bridgeService = createBridgeService(() => {
    void this.#host.panel?.providersChanged();
    void this.#settings.show();
  });
  readonly #host: PanelHost;
  /** Connected apps (cards, note search, renames) and the Inbox, followed while Logseq runs. */
  readonly #channels = new BridgeChannels({
    bridge: currentBridgeClient,
    panel: () => this.#host.panel,
    open: () => void this.#host.open(),
    requests: {
      showsGraph: (graph) => this.#bridgeSearch.showsGraph(graph),
      searchNotes: (request) => this.#bridgeSearch.search(request),
      renamePage: logseqEditor.renamePage,
    },
  });
  #privacySettings: ReturnType<typeof watchNativePrivacy> | null = null;
  #stopSettings: (() => void)[] = [];
  #stopUpdateNotice: (() => void) | null = null;

  constructor(doc: Document) {
    this.#document = doc;
    this.#host = new PanelHost({
      doc,
      dependencies: () => this.#panelDependencies(),
      onCreated: (panel) => this.#channels.replayTo(panel),
      acceptTerms: logseqTermsGate(doc),
    });
  }

  get panel(): PanelHost {
    return this.#host;
  }

  /** Adds the parts of the settings page Logseq's own form cannot draw. */
  mountSettings(): void {
    // Electron turns an occluded/minimized macOS window into a hidden document.
    // The plugin cannot change that host-wide policy, but this makes any host
    // throttling obvious in the console without exposing graph text.
    this.#document.addEventListener('visibilitychange', () => this.#logIndexVisibility(), {
      signal: this.#listeners.signal,
    });
    // A Bridge that is already running gets the lists now, not only at the first chat.
    this.#privacy.syncQuietly();
    this.#privacySettings = watchNativePrivacy(this.#document, this.#privacy.settingsOptions());
    this.#stopSettings = [
      ...(this.#bridgeService ? [watchBridgeServiceSettings(this.#document, this.#bridgeService, openErrorLogs)] : []),
      watchApiKeySettings(this.#document, () => this.#apiKeyOptions()),
      watchNativeModelSettings(this.#document, this.#modelSettingsOptions()),
    ];
  }

  async #startBridge(): Promise<void> {
    const service = this.#bridgeService;
    if (!service) return;
    const start = async () => {
      if (currentSettings().bridgeAutoStart !== false) await service.startAutomatically(this.#listeners.signal);
    };
    if (navigator.locks) await navigator.locks.request('logseq-ai-bridge-start', start);
    else await start();
  }

  async start(): Promise<void> {
    void this.#startBridge().catch(() => this.#bridgeService?.refresh().catch(() => undefined));
    this.#channels.start();
    void this.#settings.show();
    this.#stopUpdateNotice = watchBridgeUpdate(this.#bridgeService);
    if (currentSettings().panelOpen) await this.#host.open();
  }

  stop(): void {
    this.#listeners.abort();
    clearTimeout(this.#settingsTimer);
    this.#privacySettings?.stop();
    for (const stop of this.#stopSettings) stop();
    this.#stopUpdateNotice?.();
    this.#noteIndex.dispose();
    this.#ai.stopNative();
    this.#speech.dispose();
    this.#gpu.dispose();
    this.#channels.stop();
    this.#host.destroy();
  }

  buildNoteIndex(): Promise<void> {
    return this.#noteIndex.build();
  }

  async checkGpu(): Promise<void> {
    try {
      const probe = await this.#gpu.get().probe();
      if (probe.status !== 'available') recordWarning(formatGpuProbe(probe), { source: 'gpu' });

      await logseq.UI.showMsg(formatGpuProbe(probe), probe.status === 'available' ? 'success' : 'warning');
    } catch (error) {
      const reason = errorMessage(error, GPU_CHECK_MESSAGE.unknownFailure);
      recordWarning(reason, { source: 'gpu' });
      await logseq.UI.showMsg(GPU_CHECK_MESSAGE.failed(reason), 'error');
    }
  }

  blocksChanged(blocks: readonly BlockEntity[]): void {
    const uuids = blocks
      .map((block) => block.uuid)
      .filter((uuid): uuid is string => typeof uuid === 'string' && uuid !== '');
    this.#ai.blocksChanged(blocks, uuids);
    this.#noteIndex.noteChanged(uuids);
  }

  /**
   * Native graph state follows Logseq's graph boundary; the Bridge remains a
   * separate explicit CLI/MCP integration and is never selected here.
   */
  graphChanged(): void {
    this.#privacy.syncQuietly();
    this.#dropGraphState();
    this.#status.set('rag', { state: 'idle', phase: 'download', detail: NOTE_INDEX_STATUS.graphChanged });
    this.#privacySettings?.remount();
    void this.#settings.show();
    clearTimeout(this.#settingsTimer);
    this.#settingsTimer = setTimeout(() => void this.#settings.show(), SETTINGS_SECOND_REFRESH_MS);
  }

  settingsChanged(updated: PluginSettings, previous: PluginSettings): void {
    this.#settings.apply(updated);
    const isChanged = (key: keyof PluginSettings): boolean => updated?.[key] !== previous?.[key];

    // A new URL/token needs a new connection; side/size only move the panel (no chat reload).
    if (CONNECTION_KEYS.some(isChanged)) {
      void this.#host.rebuild(() => {
        this.#channels.start();
        void this.#settings.show();
      });
    } else if (PLACEMENT_KEYS.some(isChanged)) this.#host.place();
  }

  #dropGraphState(): void {
    this.#noteIndex.drop();
    this.#ai.stopNative();
  }

  #logIndexVisibility(): void {
    const { state, detail } = this.#status.current.rag;
    if (state === 'working') nativeLog.info('rag:visibility', { state: this.#document.visibilityState, detail });
  }

  /**
   * Native models and the optional CLI Bridge coexist in one model picker. The
   * panel keeps each chat bound to the chosen transport.
   */
  #panelDependencies(): Omit<PanelDeps, 'doc' | 'onClose'> {
    return {
      bridge: createLogseqBridgeClient(currentSettings(), { prepareSend: this.#bridgeSearch.prepareSend }),
      bridgeSetup: currentBridgeSetup(),
      bridgeControls: this.#bridgeService,
      bridgeProbe: currentBridgeProbe,
      editor: logseqEditor,
      prefs: this.#prefs,
      pluginEngine: this.#engineChat,
      searchNotes: (request) => this.#bridgeSearch.search(request),
      showsGraph: (graph) => this.#bridgeSearch.showsGraph(graph),
      dictation: dictationPort(this.#speech, this.#localModels),
    };
  }

  /** API keys go straight to the Bridge, which keeps them in the system's password store; Logseq's settings never hold one. */
  #apiKeyOptions(): ApiKeySettingsOptions {
    const bridge = currentBridgeClient();

    const change = async <Keys>(send: (() => Promise<Keys>) | undefined): Promise<Keys> => {
      if (!send) throw new Error('The Bridge is not set up.');

      const keys = await send();
      // The provider's models join or leave the model lists on this page and in the panel.
      void this.#settings.show();
      void this.#host.panel?.providersChanged();
      return keys;
    };

    return {
      list: bridge && (() => bridge.apiKeys()),
      save: (provider, key) => change(bridge ? () => bridge.saveApiKey(provider, key) : undefined),
      remove: (provider) => change(bridge ? () => bridge.removeApiKey(provider) : undefined),
      openLink: logseqEditor.openExternal,
    };
  }

  #modelSettingsOptions(): NativeModelSettingsOptions {
    return {
      subscribe: (listener) => this.#status.subscribe(listener),
      models: NATIVE_CHAT_MODELS.map(modelInfo),
      speechModels: NATIVE_SPEECH_MODELS.map(modelInfo),
      subscribeModels: (listener) => this.#localModels.subscribe(listener),
      install: (id) => this.#localModels.install(id),
      cancel: (id) => this.#localModels.cancelInstall(id),
      remove: (id) => this.#localModels.remove(id),
      buildRag: () => this.#noteIndex.build(),
      reinstallRag: () => this.#noteIndex.reinstallModel(),
    };
  }
}
