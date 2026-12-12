import '@logseq/libs';
import type { BlockEntity } from '@logseq/libs/dist/LSPlugin';
import { createLogseqBridgeClient, probeLogseqBridge } from './logseq-bridge-client';
import { PluginEngineChatClient } from './plugin-engine-chat-client';
import { blockTitle } from './logseq-entity-utils';
import { panelSideFromSettings, panelSizeFromSettings, pluginShellSettings, readPluginSettings } from './plugin-shell-settings/index';
import type { PluginSettings } from './plugin-shell-settings/index';
import { mountPanel } from './panel-mount/index';
import type { Mount } from './panel-mount/index';
import css from '../styles/panel-theme.css';
import { Panel } from '../panel/panel-shell/index';
import { globalSchema, labelFor, memoryWordsForSetting, OFF, pickFor, settingsChanges } from '../settings/plugin-settings-schema/index';
import type { GlobalSettings } from '../settings/plugin-settings-schema/index';
import { refreshNativePrivacy, watchNativePrivacy } from '../settings/native-privacy-settings.ts';
import { watchNativeModelSettings } from '../settings/native-model-settings.ts';
import { watchApiKeySettings } from '../settings/api-key-settings.ts';
import { bridgeGraphName, syncBridgePrivacy } from './bridge-privacy-sync.ts';
import { BridgeAiRelay } from './bridge-ai-relay.ts';
import { BridgeChannels } from './bridge-channels.ts';
import type { LocalModelState, NativeModelStatus, NativeModelTaskStatus } from '../settings/native-model-settings.ts';
import { APPEARANCE_KEYS, appearanceSettings, cleanAppearance } from '../settings/appearance-settings/index';
import { prefStore } from '../settings/persisted-preferences/index';
import type { EditorPort, ProviderInfo, SidebarPage } from '../contracts/plugin-contracts';
import { bridgeSetupCommands } from './bridge-setup';
import { rightSidebarPageCandidates } from './right-sidebar-pages';
import { formatGpuProbe, startGpuWorker } from '../engine/gpu/index.ts';
import type { GpuWorkerClient } from '../engine/gpu/index.ts';
import { nativeChatModel, NATIVE_CHAT_MODEL, NATIVE_CHAT_MODELS, NATIVE_RAG_EMBEDDING_MODEL, NATIVE_TRANSFORMERS_CACHE_KEY } from '../engine/gpu/native-huggingface-runtime.ts';
import { isInstalled, modelInstallState, modelManifest, removeModel } from '../engine/gpu/model-install.ts';
import { startModelInstaller } from '../engine/gpu/model-install-client.ts';
import type { ModelInstaller } from '../engine/gpu/model-install-client.ts';
import { NATIVE_MODEL_VERIFICATION_CACHE } from '../engine/gpu/native-model-fetch.ts';
import { nativeModelDownloadBytes } from '../engine/gpu/native-model-manifests.ts';
import type { NativeModelProgress } from '../engine/gpu/native-huggingface-runtime.ts';
import { createPluginEngineNativeReadOnlyRuntime } from '../engine/native-read-only-runtime/index.ts';
import { PLUGIN_ENGINE_NATIVE_READ_ONLY_BASE_SYSTEM_PROMPT } from '../engine/native-system-prompt.ts';
import { NativeHuggingFaceChat } from '../engine/native-huggingface-chat.ts';
import { NativeAiAutomation } from '../engine/native-ai-automation.ts';
import { NativeRag, NativeRagRefreshScheduler, startRagStoreConnection } from '../engine/native-rag.ts';
import type { RagStoreConnection } from '../engine/native-rag.ts';
import type { NativeRagBuildProgress } from '../engine/native-rag.ts';
import { ensurePluginPrivacySnapshotForGraph, policyFromPluginPrivacySnapshot, updatePluginPrivacySnapshotForGraph } from '../engine/privacy-store/index.ts';
import type { PluginPrivacySnapshot, PluginPrivacySnapshotUpdater } from '../engine/privacy-store/index.ts';
import { SdkGraphPort } from '../engine/sdk-graph/index.ts';
import { PluginEngineReadOnlyTools } from '../engine/read-only/index.ts';
import type { SdkBatchBlock, SdkInsertOptions } from '../engine/sdk-insert-writer/index.ts';
import type { SendInput } from '../transport/bridge-client/index.ts';

/** A model's pinned download size, for status text shown before a first download. */
function downloadSize(modelId: string): string {
  const bytes = nativeModelDownloadBytes(modelId);
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

/** Plugin entry: settings, toolbar button, commands, and the panel inside Logseq's DOM. */

const CONNECTION_KEYS = ['bridgeUrl', 'bridgeToken'] as const;
const currentSettings = (): PluginSettings => readPluginSettings(logseq.settings);
const currentBridgeClient = () => createLogseqBridgeClient(currentSettings());
const currentBridgeProbe = () => probeLogseqBridge(currentSettings());
const currentBridgeSetup = () => bridgeSetupCommands(
  (resource) => logseq.resolveResourceFullUrl(resource),
  globalThis.navigator?.platform,
  globalThis.navigator?.userAgent,
);

function bytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '';
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function nativeArtifactLabel(file: string | undefined): string | undefined {
  if (!file) return undefined;
  if (/decoder_model_merged.*\.onnx_data$/iu.test(file)) return 'model weights';
  if (/decoder_model_merged.*\.onnx$/iu.test(file)) return 'decoder';
  if (/tokenizer/iu.test(file)) return 'tokenizer';
  if (/config/iu.test(file)) return 'model config';
  return 'model file';
}

function nativeProgressDetail(model: string, progress: NativeModelProgress): string {
  const file = progress.file?.split('/').filter(Boolean).at(-1);
  const artifact = nativeArtifactLabel(file);
  const numeric = typeof progress.progress === 'number'
    ? (progress.progress <= 1 ? progress.progress * 100 : progress.progress)
    : typeof progress.loaded === 'number' && typeof progress.total === 'number' && progress.total > 0
      ? (progress.loaded / progress.total) * 100
      : null;
  const amount = typeof progress.loaded === 'number' && typeof progress.total === 'number' && progress.total > 0
    ? ` · ${bytes(progress.loaded)} / ${bytes(progress.total)}`
    : '';
  // Transformers.js reports the same byte events for a new HTTP transfer and
  // for reading an already-cached artifact. "Loading" is truthful for both.
  const phase = /download|progress/iu.test(progress.status) ? 'Loading' : 'Preparing';
  return `${phase} ${model}${artifact ? ` · ${artifact}` : ''}${numeric === null ? '' : ` · ${Math.max(0, Math.min(100, numeric)).toFixed(0)}%`}${amount}`;
}

function nativeProgressPhase(progress: NativeModelProgress): NativeModelTaskStatus['phase'] {
  return /download|progress/iu.test(progress.status) ? 'download' : 'prepare';
}

function isNativeWebGpuFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return /\b(?:webgpu|gpubuffer|buffer mapping|mapasync|failed to allocate memory|failed to call ortrun)\b/iu.test(message);
}

const editor: EditorPort = {
  openPage: (title) => logseq.App.pushState('page', { name: title }),
  openBlock: (uuid) => logseq.App.pushState('page', { name: uuid }),
  renamePage: async (oldTitle, newTitle, expectedPageUuid) => {
    // The bridge checked these too, but re-check at the actual SDK boundary so a page replaced
    // while its card was open cannot be renamed by title alone.
    const expected = expectedPageUuid.toLowerCase();
    const page = await logseq.Editor.getPage(oldTitle);
    if (!page || page.uuid.toLowerCase() !== expected) throw new Error('The page changed while its rename card was open. Read it again first.');
    const collision = await logseq.Editor.getPage(newTitle);
    if (collision && collision.uuid.toLowerCase() !== expected) throw new Error(`A page named "${newTitle}" now exists. Read it again first.`);
    // Logseq DB 2.0.2 refuses a title here ("Invalid page uuid"); the checked UUID works.
    await logseq.Editor.renamePage(expected, newTitle);
  },
  openExternal: (url) => void logseq.App.openExternalLink(url),
  openPluginSettings: () => logseq.showSettingsUI(),
  currentPage: async () => {
    const currentPage = (await logseq.Editor.getCurrentPage()) as (Record<string, unknown> & { uuid?: string }) | null;
    if (!currentPage?.uuid) return null;
    // getCurrentPage returns a block when you've zoomed into one.
    const kind = currentPage.page ? 'block' : 'page';
    const title = kind === 'block' ? blockTitle(currentPage as unknown as BlockEntity) : String(currentPage.title ?? currentPage.originalName ?? currentPage.name ?? '');
    return { uuid: String(currentPage.uuid), title, kind };
  },
  rightSidebarPages: async () => {
    const candidates = rightSidebarPageCandidates(parent.document);
    const pages = await Promise.all(
      candidates.map(async (candidate) => {
        try {
          const page = (await logseq.Editor.getPage(candidate.title)) as (Record<string, unknown> & { uuid?: string }) | null;
          if (!page?.uuid) return null;
          const title = String(page.title ?? page.originalName ?? page.name ?? candidate.title).trim();
          return title === '' ? null : { uuid: String(page.uuid), title, collapsed: candidate.collapsed };
        } catch {
          // A just-closed panel can disappear between the DOM scan and this SDK lookup.
          return null;
        }
      }),
    );
    // A page can be represented in more than one native sidebar panel. It is one context source.
    const unique = new Map<string, SidebarPage>();
    for (const page of pages) {
      if (!page) continue;
      const key = page.uuid.toLowerCase();
      const earlier = unique.get(key);
      // If either native panel is open, treat the shared source as open for Include collapsed.
      if (earlier) {
        if (earlier.collapsed && !page.collapsed) unique.set(key, { ...earlier, collapsed: false });
        continue;
      }
      unique.set(key, page);
    }
    return [...unique.values()];
  },
};

export async function main(): Promise<void> {
  logseq.useSettingsSchema([...pluginShellSettings, ...globalSchema([])]);
  const doc = parent.document; // Logseq's page (the plugin iframe itself stays hidden)
  logseq.provideStyle({ key: 'lsai-panel', style: css });

  let mount: Mount | null = null;
  let panel: Panel | null = null;
  let gpuWorker: GpuWorkerClient | null = null;
  let nativeModelStatus: NativeModelStatus = {
    chat: { state: 'idle', phase: 'download', detail: 'Not loaded. Browser cache keeps model files after their first download.' },
    rag: { state: 'idle', phase: 'download', detail: 'Not built for this graph yet.' },
  };
  const nativeModelListeners = new Set<(status: NativeModelStatus) => void>();
  /**
   * Which chat models are on this Mac. Only installed models are offered in
   * the Model menu, accepted by a chat or used by @ai; nothing downloads
   * because a model was picked.
   */
  const localModelStates = new Map<string, LocalModelState>();
  const localModelListeners = new Set<(states: ReadonlyMap<string, LocalModelState>) => void>();
  const localModelDownloads = new Map<string, AbortController>();
  let installer: ModelInstaller | null = null;
  const installedChatModels = (): Set<string> => new Set([...localModelStates].filter(([, state]) => state.state === 'installed').map(([id]) => id));
  /** Set once the panel and settings exist; until then there is nothing to repaint. */
  let onInstalledChange = (): void => undefined;
  const announceLocalModels = (): void => {
    for (const listener of localModelListeners) listener(localModelStates);
  };
  const refreshLocalModels = async (): Promise<void> => {
    const before = [...installedChatModels()].sort().join(',');
    try {
      const cache = await globalThis.caches.open(NATIVE_TRANSFORMERS_CACHE_KEY);
      for (const model of NATIVE_CHAT_MODELS) {
        const current = localModelStates.get(model.id)?.state;
        if (current === 'installing' || current === 'removing') continue;
        const manifest = modelManifest(model.id);
        if (!manifest) continue;
        const state = await modelInstallState(manifest, cache);
        localModelStates.set(model.id, isInstalled(state) ? { state: 'installed' } : state.files > 0 ? { state: 'partial', bytes: state.bytes } : { state: 'missing' });
      }
    } catch (error) {
      console.warn('[Logseq AI] could not read the local model cache', error);
    }
    announceLocalModels();
    if ([...installedChatModels()].sort().join(',') !== before) onInstalledChange();
  };
  let localModelsLoaded: Promise<void> | null = null;
  const localModelsReady = (): Promise<void> => (localModelsLoaded ??= refreshLocalModels());
  const installLocalModel = (id: string): void => {
    if (localModelDownloads.has(id) || !modelManifest(id)) return;
    const controller = new AbortController();
    localModelDownloads.set(id, controller);
    localModelStates.set(id, { state: 'installing', bytes: 0 });
    announceLocalModels();
    void (installer ??= startModelInstaller())
      .install(id, (progress) => {
        localModelStates.set(id, { state: 'installing', bytes: progress.bytes });
        announceLocalModels();
      }, controller.signal)
      .then(() => localModelStates.delete(id))
      .catch((error: unknown) => {
        const message = error instanceof Error && error.message.trim() !== '' ? error.message.trim() : 'The download failed.';
        localModelStates.set(id, controller.signal.aborted ? { state: 'missing' } : { state: 'error', detail: `${message} Tick again to retry.` });
      })
      .finally(() => {
        localModelDownloads.delete(id);
        const failed = localModelStates.get(id)?.state === 'error';
        void refreshLocalModels().then(() => {
          // Keep the error visible over a partly downloaded state.
          if (failed && localModelStates.get(id)?.state !== 'installed') announceLocalModels();
        });
      });
  };
  const removeLocalModel = (id: string): void => {
    const manifest = modelManifest(id);
    if (!manifest || localModelDownloads.has(id)) return;
    localModelStates.set(id, { state: 'removing' });
    announceLocalModels();
    void (async () => {
      try {
        await nativeHuggingFace.unload(id);
        const cache = await globalThis.caches.open(NATIVE_TRANSFORMERS_CACHE_KEY);
        const verified = await globalThis.caches.open(NATIVE_MODEL_VERIFICATION_CACHE).catch(() => null);
        await removeModel(manifest, cache, verified);
        localModelStates.delete(id);
      } catch (error) {
        const message = error instanceof Error && error.message.trim() !== '' ? error.message.trim() : 'Could not delete the model files.';
        localModelStates.set(id, { state: 'error', detail: message });
      }
      await refreshLocalModels();
    })();
  };
  const nativeModelProgressTimes = new Map<keyof NativeModelStatus, number>();
  const nativeModelProgressPending = new Map<keyof NativeModelStatus, NativeModelTaskStatus>();
  const nativeModelProgressTimers = new Map<keyof NativeModelStatus, ReturnType<typeof setTimeout>>();
  const setNativeModelStatus = (kind: keyof NativeModelStatus, task: NativeModelTaskStatus, fromProgress = false): void => {
    if (!fromProgress) {
      const timer = nativeModelProgressTimers.get(kind);
      if (timer) clearTimeout(timer);
      nativeModelProgressTimers.delete(kind);
      nativeModelProgressPending.delete(kind);
    }
    nativeModelStatus = { ...nativeModelStatus, [kind]: task };
    for (const listener of nativeModelListeners) listener(nativeModelStatus);
  };
  const flushNativeModelProgress = (kind: keyof NativeModelStatus): void => {
    nativeModelProgressTimers.delete(kind);
    const task = nativeModelProgressPending.get(kind);
    nativeModelProgressPending.delete(kind);
    if (!task) return;
    nativeModelProgressTimes.set(kind, Date.now());
    setNativeModelStatus(kind, task, true);
  };
  const nativeModelProgress = (kind: keyof NativeModelStatus, model: string) => (progress: NativeModelProgress): void => {
    // Transformers.js can emit dozens of byte updates a second. Coalesce them
    // into one stable line per second, retaining the newest byte count.
    nativeModelProgressPending.set(kind, { state: 'working', phase: nativeProgressPhase(progress), detail: nativeProgressDetail(model, progress) });
    const now = Date.now();
    const latest = nativeModelProgressTimes.get(kind) ?? 0;
    if (now - latest >= 1_000) {
      flushNativeModelProgress(kind);
      return;
    }
    if (!nativeModelProgressTimers.has(kind)) {
      nativeModelProgressTimers.set(kind, setTimeout(() => flushNativeModelProgress(kind), 1_000 - (now - latest)));
    }
  };
  const nativeRagProgressTime = { value: 0 };
  const nativeRagSummary = { pages: 0, chunks: 0 };
  const nativeRagBuildProgress = (progress: NativeRagBuildProgress): void => {
    const now = Date.now();
    if (now - nativeRagProgressTime.value < 1_000 && progress.phase !== 'saving') return;
    nativeRagProgressTime.value = now;
    if (progress.phase === 'indexing') {
      nativeRagSummary.pages = progress.totalPages;
      nativeRagSummary.chunks = progress.chunks;
      const reused = progress.reused > 0 ? ` · ${progress.reused} unchanged` : '';
      setNativeModelStatus('rag', { state: 'working', phase: 'index', detail: `Indexing pages ${progress.pages}/${progress.totalPages} · ${progress.embedded} note chunks embedded${reused}. Progress is saved as it goes.` });
      return;
    }
    setNativeModelStatus('rag', { state: 'working', phase: 'index', detail: `Saving local RAG index · ${progress.totalPages} pages checked` });
  };
  // Electron turns an occluded/minimized macOS window into a hidden document.
  // The plugin cannot change that host-wide policy, but this makes any host
  // throttling obvious in the console without exposing graph text.
  doc.addEventListener('visibilitychange', () => {
    if (nativeModelStatus.rag.state !== 'working') return;
    console.info('[Logseq AI][native] rag:visibility', { state: doc.visibilityState, detail: nativeModelStatus.rag.detail });
  });
  const resetNativeGpuWorker = (reason: string): void => {
    const staleWorker = gpuWorker;
    gpuWorker = null;
    staleWorker?.dispose();
    console.warn('[Logseq AI][native] gpu:worker-reset', { reason });
  };
  const activePluginGraphName = async (): Promise<string | null> => {
    const graph = await logseq.App.getCurrentGraph().catch(() => null);
    return typeof graph?.name === 'string' && graph.name.trim() !== '' ? graph.name : null;
  };
  let activeNativeRag: { graph: string; rag: NativeRag; changes: NativeRagRefreshScheduler; nativeGraph: SdkGraphPort; policy: ReturnType<typeof policyFromPluginPrivacySnapshot>; snapshot: Awaited<ReturnType<typeof ensurePluginPrivacySnapshotForGraph>> } | null = null;
  // Vectors are parsed, kept and scored in their own worker, never in this frame.
  let ragStore: RagStoreConnection | null = null;
  let ragStoreNames = 0;
  /** Stops the current index's refreshes and frees its vectors (graph or privacy changed). */
  const dropNativeRag = (): void => {
    const state = activeNativeRag;
    activeNativeRag = null;
    if (!state) return;
    state.changes.stop();
    void state.rag.dispose().catch(() => undefined);
  };
  const nativeRagForActiveGraph = async (): Promise<NonNullable<typeof activeNativeRag>> => {
    const graph = await activePluginGraphName();
    if (!graph) throw new Error('Native Qwen runtime needs Logseq to have one active DB graph.');
    if (activeNativeRag?.graph === graph) return activeNativeRag;
    const snapshot = await ensurePluginPrivacySnapshotForGraph(logseq.FileStorage, graph);
    const nativeGraph = new SdkGraphPort({ db: logseq.DB, graph });
    const ensureGraph = async (): Promise<void> => {
      if ((await activePluginGraphName()) !== graph) throw new Error('The active graph changed while native RAG was running.');
      const readiness = await nativeGraph.readiness();
      if (!readiness.supported) throw new Error('Native RAG requires the Logseq DB graph schema.');
    };
    await ensureGraph();
    const policy = policyFromPluginPrivacySnapshot(snapshot);
    const rag = new NativeRag({
      graphName: graph,
      graph: nativeGraph,
      policy,
      storage: logseq.FileStorage,
      embed: async (texts) => {
        const worker = (gpuWorker ??= startGpuWorker());
        return worker.embedRagBatched(texts);
      },
      // The worker keeps its physical WebGPU batches at two texts. Sending a
      // small logical group to it keeps a long build moving when Electron
      // throttles this plugin frame in the background.
      embedJobSize: 32,
      ensureGraph,
      policyUpdatedAt: snapshot.updatedAt,
      bannedWords: async () => snapshot.bannedWords,
      onProgress: nativeRagBuildProgress,
      // A fresh name per index: a replaced index can never touch its successor's vectors.
      vectors: (ragStore ??= startRagStoreConnection()).store(`rag-${++ragStoreNames}`),
    });
    // A graph edit never rebuilds the whole index: once the user has been idle
    // (and is not typing in a block), only the changed pages are re-chunked,
    // and only fragments whose text changed are embedded again.
    const changes = new NativeRagRefreshScheduler({
      hasIndex: () => rag.hasIndex(),
      refresh: (uuids) => rag.refresh(uuids),
      isEditing: async () => {
        const editing = await logseq.Editor.checkEditing();
        return editing !== false;
      },
      onPending: (count) => {
        if (nativeModelStatus.rag.state === 'working') return;
        if (count === 0) setNativeModelStatus('rag', { state: 'ready', phase: 'ready', detail: 'Index is up to date with your latest edits.' });
        else setNativeModelStatus('rag', { state: 'ready', phase: 'ready', detail: `${count} changed block${count === 1 ? '' : 's'} will be re-indexed after a quiet moment.` });
      },
      onError: (error) => console.warn('[Logseq AI] native RAG change tracking failed', error),
    });
    activeNativeRag = { graph, rag, changes, nativeGraph, policy, snapshot };
    return activeNativeRag;
  };
  const nativeHuggingFace = new NativeHuggingFaceChat({
    worker: () => (gpuWorker ??= startGpuWorker()),
    resetWorker: () => resetNativeGpuWorker('native Qwen requested a fresh WebGPU worker'),
    retrieve: async (query) => (await nativeRagForActiveGraph()).rag.context(query),
  });
  /** @ai's model and web search, under their 0.30.124 names, or their earlier worker* names. */
  const aiModelSetting = (): string | undefined => currentSettings().aiModel ?? currentSettings().workerModel;
  const aiWebSetting = (): boolean => (currentSettings().aiWebSearch ?? currentSettings().workerWeb) === true;
  /** @ai is intentionally native-only. A stale Bridge choice disables it rather than falling back. */
  const nativeAiModel = (): string | null => {
    const selected = aiModelSetting();
    if (selected === OFF) return null;
    const installed = installedChatModels();
    if (selected === undefined || selected === '') return installed.has(NATIVE_CHAT_MODEL.id) ? NATIVE_CHAT_MODEL.id : null;
    return nativeHuggingFace.models().filter((model) => installed.has(model.id)).find((model) => selected === model.label || selected.endsWith(` · ${model.label}`))?.id ?? null;
  };
  /** @ai's Bridge model (Claude, Codex…), when the setting names one the Bridge offers. */
  const bridgeAiModel = (): { provider: string; model: string } | null => {
    const selected = aiModelSetting();
    if (!selected || selected === OFF) return null;
    return pickFor(models.filter((provider) => provider.id !== 'native-huggingface'), selected);
  };
  /** The Bridge holds its @ai model and web search itself; they must match the settings. */
  const syncBridgeAiModel = async (): Promise<void> => {
    const bridge = currentBridgeClient();
    if (!bridge) return;
    await bridge.saveWorker(bridgeAiModel()).catch((error) => console.warn('[Logseq AI] could not set the Bridge @ai model', error));
    await bridge.saveWorkerWeb(aiWebSetting()).catch((error) => console.warn('[Logseq AI] could not set @ai web search', error));
    // The Bridge builds every prompt, so it keeps the memory budget too.
    await bridge.saveMemoryWords(memoryWordsForSetting(currentSettings().memoryWords)).catch((error) => console.warn('[Logseq AI] could not set the memory budget', error));
  };
  /**
   * The Bridge keeps no note index: a Bridge model's search_knowledge call is
   * answered from this panel's browser index, for the graph the Bridge reads.
   * Block refs only; the Bridge re-reads them through the model's privacy view.
   */
  const searchNotesForBridge = async ({ query, locality, graph }: { query: string; locality: 'local' | 'cloud'; graph: string }): Promise<{ uuid: string; ordinal: number }[]> => {
    const current = await activePluginGraphName();
    if (!current || bridgeGraphName(current) !== graph) throw new Error('Logseq shows a different graph than the Bridge reads, so the note index was not searched.');
    const state = await nativeRagForActiveGraph();
    if (!(await state.rag.hasIndex())) throw new Error('This graph has no note index yet. The user can build it in Settings → Note search.');
    return state.rag.searchRefs(query, locality);
  };
  /** True when this window shows the graph the Bridge reads; a second Logseq window may not. */
  const showsBridgeGraph = async (graph: string): Promise<boolean> => {
    const current = await activePluginGraphName();
    return current !== null && bridgeGraphName(current) === graph;
  };
  /** What the note index finds for each @ai question, for the Bridge model that answers it. */
  const foundForBridgeAi = async (notes: readonly { uuid: string; text: string }[], locality: 'local' | 'cloud'): Promise<Record<string, { uuid: string; ordinal: number }[]>> => {
    const found: Record<string, { uuid: string; ordinal: number }[]> = {};
    try {
      const state = await nativeRagForActiveGraph();
      if (!(await state.rag.hasIndex())) return found;
      for (const note of notes) {
        // The note itself is read anyway; the rest is what the question is about.
        const refs = (await state.rag.searchRefs(note.text, locality)).filter((ref) => ref.uuid.toLowerCase() !== note.uuid);
        if (refs.length > 0) found[note.uuid] = refs;
      }
    } catch (error) {
      console.warn('[Logseq AI] the note index could not search for @ai', error);
    }
    return found;
  };
  const bridgeAi = new BridgeAiRelay({
    send: async (notes) => {
      const bridge = currentBridgeClient();
      const target = bridgeAiModel();
      if (!bridge || !target) return;
      // The Bridge reads these notes for a Bridge model: it needs the current lists first.
      await syncPrivacyToBridge();
      // Unknown providers count as cloud: the stricter view.
      const found = await foundForBridgeAi(notes, target.provider === 'ollama' ? 'local' : 'cloud');
      await bridge.graphEvents(notes.map((note) => note.uuid), found);
    },
    editingBlock: async () => {
      const editing = await logseq.Editor.checkEditing();
      return typeof editing === 'string' ? editing : null;
    },
    onError: (error) => console.warn('[Logseq AI] could not send @ai notes to the Bridge', error),
  });
  let nativeAi: { graph: string; automation: NativeAiAutomation } | null = null;
  const nativeAiForActiveGraph = async (): Promise<NativeAiAutomation> => {
    const state = await nativeRagForActiveGraph();
    if (nativeAi?.graph === state.graph) return nativeAi.automation;
    const ensureGraph = async (): Promise<void> => {
      if ((await activePluginGraphName()) !== state.graph) throw new Error('The active graph changed while @ai was running.');
    };
    // The same privacy-filtered, reference-redacted rendering as the native get_page tool.
    const pageReader = new PluginEngineReadOnlyTools({ reader: state.nativeGraph, policy: state.policy, ensureGraph });
    const automation = new NativeAiAutomation({
      pageOutline: (pageId) => pageReader.pageOutline(pageId, { locality: 'local' }),
      graph: state.nativeGraph,
      policy: state.policy,
      ensureGraph,
      chat: nativeHuggingFace,
      model: nativeAiModel,
      bannedWords: async () => (await ensurePluginPrivacySnapshotForGraph(logseq.FileStorage, state.graph)).bannedWords,
      // The automation hands over inert plain text (no tags, links, refs,
      // properties, macros, images or HTML), so Logseq stores words only.
      appendReply: async (sourceUuid, text) => {
        await logseq.Editor.insertBlock(sourceUuid, `AI: ${text}`, { sibling: false });
      },
      // Logseq saves a block while it is typed; answer only once the user has left it.
      editingBlock: async () => {
        const editing = await logseq.Editor.checkEditing();
        return typeof editing === 'string' ? editing : editing === true;
      },
      onError: (error) => console.warn('[Logseq AI] native @ai failed', error),
    });
    nativeAi = { graph: state.graph, automation };
    return automation;
  };
  const pluginAppendEditor = {
    async insertBatchBlock(parent: string, batch: readonly SdkBatchBlock[], options: SdkInsertOptions) {
      const inserted = await logseq.Editor.insertBatchBlock(
        parent,
        batch as unknown as Parameters<typeof logseq.Editor.insertBatchBlock>[1],
        options,
      );
      return inserted?.map((block) => ({ uuid: block.uuid })) ?? null;
    },
  };
  const pluginUpdateEditor = {
    async updateBlock(uuid: string, content: string): Promise<void> {
      await logseq.Editor.updateBlock(uuid, content);
    },
  };
  const pluginPageEditor = {
    async createPage(title: string): Promise<void> {
      await logseq.Editor.createPage(title, {}, { redirect: false });
    },
    async deletePage(title: string): Promise<void> {
      await logseq.Editor.deletePage(title);
    },
    renamePage: editor.renamePage,
  };
  const pluginBlockStructureEditor = {
    async removeBlock(uuid: string): Promise<void> {
      await logseq.Editor.removeBlock(uuid);
    },
    async moveBlock(sourceUuid: string, targetUuid: string, options: { before: boolean; children: boolean }): Promise<void> {
      await logseq.Editor.moveBlock(sourceUuid, targetUuid, options);
    },
  };
  const pluginMetadataEditor = {
    async upsertBlockProperty(uuid: string, property: string, value: string | number | boolean): Promise<void> {
      await logseq.Editor.upsertBlockProperty(uuid, property, value, { reset: true });
    },
    async removeBlockProperty(uuid: string, property: string): Promise<void> {
      await logseq.Editor.removeBlockProperty(uuid, property);
    },
    async addBlockTag(uuid: string, tagUuid: string): Promise<void> {
      await logseq.Editor.addBlockTag(uuid, tagUuid);
    },
    async removeBlockTag(uuid: string, tagUuid: string): Promise<void> {
      await logseq.Editor.removeBlockTag(uuid, tagUuid);
    },
    // class: true makes a real user tag (user.class/…); createTag would make a plugin-owned one.
    async createTag(title: string): Promise<string> {
      const page = await logseq.Editor.createPage(title, {}, { redirect: false, class: true } as never);
      if (!page?.uuid) throw new Error(`Logseq did not create #${title}.`);
      return page.uuid;
    },
  };
  // This object is inert until an explicit Plugin-engine tab is selected. Its
  // factory rechecks the active graph and imported privacy snapshot before it
  // can create a durable chat or ask a local model.
  const pluginEngineChat = new PluginEngineChatClient({
    createRuntime: async (events, review) => {
      const graph = await activePluginGraphName();
      if (!graph) throw new Error('Plugin engine beta needs Logseq to have one active graph');
      // Native DB chats own their policy from first use. This deliberately
      // never imports Bridge configuration; the explicit import command below
      // remains only a one-time migration option for existing users.
      await ensurePluginPrivacySnapshotForGraph(logseq.FileStorage, graph);
      return createPluginEngineNativeReadOnlyRuntime({
        db: logseq.DB,
        graph,
        activeGraph: activePluginGraphName,
        storage: logseq.FileStorage,
        ollama: nativeHuggingFace,
        baseSystemPrompt: PLUGIN_ENGINE_NATIVE_READ_ONLY_BASE_SYSTEM_PROMPT,
        events,
        review,
        appendWrite: { editor: pluginAppendEditor, updateEditor: pluginUpdateEditor, pageEditor: pluginPageEditor, blockEditor: pluginBlockStructureEditor, metadataEditor: pluginMetadataEditor, approvals: review },
      });
    },
    models: async () => {
      await localModelsReady();
      const installed = installedChatModels();
      return nativeHuggingFace.models().filter((model) => installed.has(model.id));
    },
    nativeQwen: {
      status: (model) => nativeHuggingFace.status(model),
      streamTo: (signal, listener) => nativeHuggingFace.streamTo(signal, listener),
      attachImages: (signal, images) => nativeHuggingFace.attachImages(signal, images),
      readsImages: (model) => nativeChatModel(model)?.images === true,
      prepare: async (model = NATIVE_CHAT_MODEL.id) => {
        const label = nativeChatModel(model)?.label ?? 'browser-local model';
        setNativeModelStatus('chat', { state: 'working', phase: 'download', detail: `Loading ${label} for this chat…` });
        try {
          await nativeHuggingFace.prepare(model, nativeModelProgress('chat', label));
          setNativeModelStatus('chat', { state: 'ready', phase: 'ready', detail: 'Ready for native chat in this Logseq session.' });
        } catch (error) {
          const message = error instanceof Error && error.message.trim() !== '' ? error.message.trim() : 'Browser-local model preparation failed.';
          setNativeModelStatus('chat', { state: 'error', phase: 'prepare', detail: message });
          throw error;
        }
      },
      restart: async (model = NATIVE_CHAT_MODEL.id) => {
        const label = nativeChatModel(model)?.label ?? 'browser-local model';
        setNativeModelStatus('chat', { state: 'working', phase: 'prepare', detail: `Restarting ${label}…` });
        try {
          await nativeHuggingFace.restart(model);
          setNativeModelStatus('chat', { state: 'ready', phase: 'ready', detail: 'Ready for native chat in this Logseq session.' });
        } catch (error) {
          const message = error instanceof Error && error.message.trim() !== '' ? error.message.trim() : 'Browser-local model restart failed.';
          setNativeModelStatus('chat', { state: 'error', phase: 'prepare', detail: message });
          throw error;
        }
      },
    },
  });
  // Native DB policy controls live under Logseq's settings heading. A change
  // waits for local turns to finish, then forces the next turn to construct a
  // runtime from the newly validated graph-scoped snapshot.
  const savePrivacyPolicy = (graph: string, update: PluginPrivacySnapshotUpdater): Promise<PluginPrivacySnapshot> =>
    pluginEngineChat.updatePrivacy(async () => {
      if ((await activePluginGraphName()) !== graph) throw new Error('The active graph changed. Reopen Settings before changing its privacy policy.');
      const saved = await updatePluginPrivacySnapshotForGraph(logseq.FileStorage, graph, update);
      dropNativeRag();
      nativeAi?.automation.stop();
      nativeAi = null;
      return saved;
    });
  /**
   * The Bridge enforces the panel's lists, so it gets them before any note
   * can reach a Bridge model. Throws when it can't take them: the caller must
   * stop. Without a Bridge or an open graph there is nothing to protect.
   */
  const syncPrivacyToBridge = async (): Promise<void> => {
    const bridge = currentBridgeClient();
    const graph = await activePluginGraphName();
    if (!bridge || !graph) return;
    await syncBridgePrivacy({ bridge, graph, load: (name) => ensurePluginPrivacySnapshotForGraph(logseq.FileStorage, name), update: savePrivacyPolicy });
  };
  const syncPrivacyQuietly = (): void => {
    void syncPrivacyToBridge().catch((error) => console.warn('[Logseq AI] could not send the privacy lists to the Bridge; it gets them before the next Bridge chat', error));
  };
  // A Bridge that is already running gets the lists now, not only at the first chat.
  syncPrivacyQuietly();
  const stopNativePrivacy = watchNativePrivacy(doc, {
    activeGraph: activePluginGraphName,
    loadPolicy: async (graph) => {
      if ((await activePluginGraphName()) !== graph) throw new Error('The active graph changed. Reopen Settings to view its privacy policy.');
      return ensurePluginPrivacySnapshotForGraph(logseq.FileStorage, graph);
    },
    updatePolicy: async (graph, update) => {
      const saved = await savePrivacyPolicy(graph, update);
      syncPrivacyQuietly();
      return saved;
    },
  });
  // API keys go straight to the Bridge, which keeps them in the Keychain; Logseq's settings never hold one.
  const stopApiKeySettings = watchApiKeySettings(doc, () => {
    const bridge = currentBridgeClient();
    return {
      list: bridge ? () => bridge.apiKeys() : null,
      save: async (provider, key) => {
        if (!bridge) throw new Error('The Bridge is not set up.');
        const keys = await bridge.saveApiKey(provider, key);
        // The new provider's models join the model lists on this page and in the panel.
        void showSettings();
        void panel?.providersChanged();
        return keys;
      },
      remove: async (provider) => {
        if (!bridge) throw new Error('The Bridge is not set up.');
        const keys = await bridge.removeApiKey(provider);
        void showSettings();
        void panel?.providersChanged();
        return keys;
      },
      openLink: (url) => void logseq.App.openExternalLink(url),
    };
  });
  const stopNativeModelSettings = watchNativeModelSettings(doc, {
    subscribe: (listener) => {
      nativeModelListeners.add(listener);
      listener(nativeModelStatus);
      return () => nativeModelListeners.delete(listener);
    },
    models: NATIVE_CHAT_MODELS.map((model) => ({ id: model.id, label: model.label.replace(/ · .*$/u, ''), note: model.note, bytes: nativeModelDownloadBytes(model.id) })),
    subscribeModels: (listener) => {
      localModelListeners.add(listener);
      listener(localModelStates);
      void refreshLocalModels();
      return () => localModelListeners.delete(listener);
    },
    install: installLocalModel,
    cancel: (id) => localModelDownloads.get(id)?.abort(new Error('Download cancelled.')),
    remove: removeLocalModel,
    buildRag: () => buildNativeRag(),
    reinstallRag: () => reinstallNativeRag(),
  });

  const prefs = prefStore(currentSettings, (patch) => logseq.updateSettings(patch));

  // The settings page lists the models the bridge has, and shows what @ai has in force.
  let models: ProviderInfo[] = [];
  // Keep the schema defaults locally even while the bridge is off. Otherwise Logseq's string
  // setting value ("14") can be compared with an older numeric cache (14) and echo forever.
  let shown: GlobalSettings = {
    activityDetail: prefs.get().activityDetail,
    ...appearanceSettings(prefs.get().appearance),
  };
  const showSettings = async (): Promise<void> => {
    try {
      const nativeProviders = await pluginEngineChat.providers();
      const bridgeProviders = await currentBridgeClient()?.providers().catch(() => []) ?? [];
      const providers = [...nativeProviders, ...bridgeProviders];
      models = providers;
      logseq.useSettingsSchema([...pluginShellSettings, ...globalSchema(providers)]);
      void syncBridgeAiModel();
      const label = (pick: { provider: string; model: string } | null | undefined): string | undefined => labelFor(providers, pick) ?? undefined;
      const preferences = prefs.get();
      shown = {
        activityDetail: preferences.activityDetail,
        ...appearanceSettings(preferences.appearance),
        ...(label(preferences) ? { defaultModel: label(preferences) as string } : {}),
        // Carry the @ai choices over to their new names once, so the page keeps showing them.
        ...(currentSettings().aiModel === undefined && currentSettings().workerModel !== undefined ? { aiModel: currentSettings().workerModel } : {}),
        ...(currentSettings().aiWebSearch === undefined && currentSettings().workerWeb !== undefined ? { aiWebSearch: currentSettings().workerWeb } : {}),
      };
      logseq.updateSettings(shown);
    } catch {
      // A DB graph or local model can be unavailable while Logseq is opening.
      // Keep the schema usable; the native panel reports readiness on use.
      logseq.useSettingsSchema([...pluginShellSettings, ...globalSchema([])]);
    }
  };
  onInstalledChange = (): void => {
    void panel?.localModelsChanged();
    void showSettings();
  };
  const applySettings = (next: PluginSettings): void => {
    const activityDetailChanged = next.activityDetail !== undefined && next.activityDetail !== shown.activityDetail;
    const hasAppearance = APPEARANCE_KEYS.some((key) => next[key] !== undefined);
    // Compare parsed values, never their transport representation. Logseq's settings schema
    // uses strings, while an older in-memory cache can still contain a numeric font size.
    const wasAppearance = cleanAppearance({
      fontFamily: shown.appearanceFont,
      fontSize: shown.appearanceSize,
      lightBackground: shown.appearanceLightBackground,
      lightText: shown.appearanceLightText,
      darkBackground: shown.appearanceDarkBackground,
      darkText: shown.appearanceDarkText,
    });
    const appearance = cleanAppearance({
      fontFamily: next.appearanceFont ?? wasAppearance.fontFamily,
      fontSize: next.appearanceSize ?? wasAppearance.fontSize,
      lightBackground: next.appearanceLightBackground ?? wasAppearance.lightBackground,
      lightText: next.appearanceLightText ?? wasAppearance.lightText,
      darkBackground: next.appearanceDarkBackground ?? wasAppearance.darkBackground,
      darkText: next.appearanceDarkText ?? wasAppearance.darkText,
    });
    const appearanceChanged =
      hasAppearance &&
      (appearance.fontFamily !== wasAppearance.fontFamily ||
        appearance.fontSize !== wasAppearance.fontSize ||
        appearance.lightBackground !== wasAppearance.lightBackground ||
        appearance.lightText !== wasAppearance.lightText ||
        appearance.darkBackground !== wasAppearance.darkBackground ||
        appearance.darkText !== wasAppearance.darkText);
    const changes = settingsChanges(next, shown, models);
    for (const settingKey of Object.keys(shown) as (keyof GlobalSettings)[]) {
      if (!APPEARANCE_KEYS.includes(settingKey as (typeof APPEARANCE_KEYS)[number]) && next[settingKey] !== undefined) Object.assign(shown, { [settingKey]: next[settingKey] });
    }
    if (hasAppearance) Object.assign(shown, appearanceSettings(appearance));
    if (activityDetailChanged) panel?.activityDetailChanged(next.activityDetail as import('../contracts/plugin-contracts').ActivityDetail);
    // This callback observes an update Logseq has already persisted. Never write it back from
    // here: doing so creates an updateSettings feedback loop when the bridge is unavailable.
    if (appearanceChanged) panel?.appearanceChanged(appearance);
    if (changes.defaultModel) {
      prefs.set(changes.defaultModel);
      panel?.defaultsChanged();
    }
    if (next.aiModel !== undefined || next.aiWebSearch !== undefined || next.workerModel !== undefined || next.workerWeb !== undefined || next.memoryWords !== undefined) void syncBridgeAiModel();
    // Normal settings now stay inside the plugin. CLI/MCP preferences are
    // deliberately not mirrored here; the Bridge owns those only when a CLI
    // integration explicitly starts it.
  };

  /**
   * Bridge chats use the native index: the panel sends block references
   * (never note text) and the Bridge re-renders them through its own privacy
   * view and banned-words review. Without a native index nothing is added and
   * the Bridge behaves as before. If the index exists but retrieval fails, an
   * empty list still tells the Bridge not to fall back to retrieval of its own.
   */
  const nativeRetrievalForSend = async (input: SendInput): Promise<SendInput> => {
    try {
      await syncPrivacyToBridge();
    } catch (error) {
      const reason = error instanceof Error && error.message.trim() !== '' ? error.message.trim() : 'unknown error';
      throw new Error(`Not sent: the Bridge didn't receive your privacy lists (${reason}).`);
    }
    if (input.retrieved !== undefined || input.text.trim() === '') return input;
    let state: Awaited<ReturnType<typeof nativeRagForActiveGraph>>;
    try {
      state = await nativeRagForActiveGraph();
      if (!(await state.rag.hasIndex())) return input;
    } catch {
      return input;
    }
    try {
      // Unknown providers count as cloud: the stricter view.
      const locality = input.provider === 'ollama' ? 'local' : 'cloud';
      return { ...input, retrieved: await state.rag.searchRefs(input.text, locality) };
    } catch (error) {
      console.warn('[Logseq AI] native retrieval for a Bridge chat failed', error);
      return { ...input, retrieved: [] };
    }
  };

  const open = async (): Promise<Panel> => {
    if (!mount) {
      mount = mountPanel(doc, { side: panelSideFromSettings(currentSettings()), size: panelSizeFromSettings(currentSettings()), onResize: (panelSize) => logseq.updateSettings({ panelSize }) });
    }
    mount.setVisible(true);
    if (!panel) {
      panel = new Panel(mount.root, {
        doc,
        // Native models and the optional CLI Bridge now coexist in one model
        // picker. The panel keeps each chat bound to the chosen transport.
        bridge: createLogseqBridgeClient(currentSettings(), { prepareSend: nativeRetrievalForSend }),
        bridgeSetup: currentBridgeSetup(),
        bridgeProbe: currentBridgeProbe,
        editor,
        prefs,
        pluginEngine: pluginEngineChat,
        searchNotes: searchNotesForBridge,
        showsGraph: showsBridgeGraph,
        onClose: () => close(),
      });
      panel.setCurrentPage(await editor.currentPage().catch(() => null));
      void panel.start();
      channels.replayTo(panel);
    }
    logseq.updateSettings({ panelOpen: true });
    return panel;
  };

  const close = (): void => {
    mount?.setVisible(false);
    logseq.updateSettings({ panelOpen: false });
  };

  // Connected apps (cards, note search, renames) and the Inbox, followed while Logseq runs.
  const channels = new BridgeChannels({
    bridge: currentBridgeClient,
    panel: () => panel,
    open: () => void open(),
    requests: {
      showsGraph: showsBridgeGraph,
      searchNotes: searchNotesForBridge,
      renamePage: (oldTitle, newTitle, pageUuid) => editor.renamePage(oldTitle, newTitle, pageUuid),
    },
  });

  const rebuild = async (): Promise<void> => {
    const wasOpen = mount !== null && currentSettings().panelOpen !== false;
    panel?.destroy();
    mount?.destroy();
    panel = null;
    mount = null;
    channels.start();
    void showSettings();
    if (wasOpen) await open();
  };

  const toggle = async (): Promise<void> => {
    if (mount && !mount.root.classList.contains('lsai-hidden')) close();
    else (await open()).focus();
  };

  const pin = async (blocks: { uuid: string; title: string }[]): Promise<void> => {
    const openedPanel = await open();
    openedPanel.pinBlocks(blocks);
    openedPanel.focus();
  };

  /** Opens another native DB chat tab. */
  const openPluginEngineChat = async (): Promise<void> => {
    try {
      const openedPanel = await open();
      await openedPanel.openPluginEngineChat();
      openedPanel.focus();
    } catch (error) {
      const message = error instanceof Error && error.message.trim() !== '' ? error.message.trim() : 'Native DB chat is not ready.';
      await logseq.UI.showMsg('Logseq AI native DB chat: ' + message, 'warning');
    }
  };

  const checkGpuReadiness = async (): Promise<void> => {
    try {
      gpuWorker ??= startGpuWorker();
      const probe = await gpuWorker.probe();
      await logseq.UI.showMsg(formatGpuProbe(probe), probe.status === 'available' ? 'success' : 'warning');
    } catch (error) {
      const message = error instanceof Error && error.message.trim() !== '' ? error.message.trim() : 'GPU readiness check failed.';
      await logseq.UI.showMsg('Logseq AI GPU readiness: ' + message, 'error');
    }
  };

  const buildNativeRag = async (): Promise<void> => {
    nativeRagSummary.pages = 0;
    nativeRagSummary.chunks = 0;
    setNativeModelStatus('rag', { state: 'working', phase: 'download', detail: `Preparing Qwen3-Embedding-0.6B (a first use downloads ${downloadSize(NATIVE_RAG_EMBEDDING_MODEL.id)}, checked against pinned SHA-256s)…` });
    try {
      const worker = (gpuWorker ??= startGpuWorker());
      await worker.prepareNativeRagModel(nativeModelProgress('rag', 'Qwen3-Embedding-0.6B'));
      setNativeModelStatus('rag', { state: 'working', phase: 'index', detail: 'Embedding model ready. Starting this graph’s private RAG index…' });
      const state = await nativeRagForActiveGraph();
      await state.rag.rebuild();
      state.changes.clear();
      setNativeModelStatus('rag', { state: 'ready', phase: 'ready', detail: `Complete · ${nativeRagSummary.pages} pages scanned · ${nativeRagSummary.chunks} note chunks indexed.` });
      await logseq.UI.showMsg('Logseq AI native RAG index is ready with Qwen3-Embedding-0.6B.', 'success');
    } catch (error) {
      if (isNativeWebGpuFailure(error)) resetNativeGpuWorker('native RAG WebGPU allocation failed');
      const message = error instanceof Error && error.message.trim() !== '' ? error.message.trim() : 'Native RAG indexing failed.';
      setNativeModelStatus('rag', { state: 'error', phase: 'index', detail: message });
      await logseq.UI.showMsg('Logseq AI native RAG: ' + message, 'error');
    }
  };

  const reinstallNativeRag = async (): Promise<void> => {
    setNativeModelStatus('rag', { state: 'working', phase: 'download', detail: 'Removing cached Qwen3-Embedding-0.6B files…' });
    try {
      // A reinstall is also an explicit recovery action after a device error.
      resetNativeGpuWorker('manual native RAG reinstall');
      const worker = (gpuWorker ??= startGpuWorker());
      await worker.reinstallNativeRagModel();
      await buildNativeRag();
    } catch (error) {
      if (isNativeWebGpuFailure(error)) resetNativeGpuWorker('native RAG reinstall WebGPU allocation failed');
      const message = error instanceof Error && error.message.trim() !== '' ? error.message.trim() : 'Native RAG reinstall failed.';
      setNativeModelStatus('rag', { state: 'error', phase: 'download', detail: message });
      await logseq.UI.showMsg('Logseq AI native RAG: ' + message, 'error');
    }
  };

  logseq.provideModel({ lsaiToggle: () => void toggle() });
  logseq.App.registerUIItem('toolbar', {
    key: 'lsai-toggle',
    template: '<a class="button" data-on-click="lsaiToggle" title="Logseq AI"><span style="font-weight:700;font-size:12px;letter-spacing:.5px">AI</span></a>',
  });
  logseq.App.registerCommandPalette({ key: 'lsai-toggle', label: 'Logseq AI: Toggle panel', keybinding: { binding: 'mod+alt+a' } }, () => void toggle());
  logseq.App.registerCommandPalette({ key: 'lsai-gpu-readiness', label: 'Logseq AI: Check GPU readiness' }, () => void checkGpuReadiness());
  logseq.App.registerCommandPalette({ key: 'lsai-plugin-engine-chat', label: 'Logseq AI: New Plugin engine local chat (beta)' }, () => void openPluginEngineChat());
  logseq.App.registerCommandPalette({ key: 'lsai-native-rag-build', label: 'Logseq AI: Download embedding model and build RAG' }, () => void buildNativeRag());
  logseq.App.registerCommandPalette({ key: 'lsai-ask-selection', label: 'Logseq AI: Ask about the selected blocks' }, async () => {
    const blocks = (await logseq.Editor.getSelectedBlocks()) ?? [];
    await pin(blocks.map((block) => ({ uuid: block.uuid, title: blockTitle(block) })));
  });
  logseq.Editor.registerBlockContextMenuItem('Ask Logseq AI about this block', async ({ uuid }) => {
    const block = await logseq.Editor.getBlock(uuid);
    await pin([{ uuid, title: blockTitle(block) }]);
  });
  logseq.Editor.registerSlashCommand('Ask Logseq AI', async ({ uuid }) => {
    const block = await logseq.Editor.getBlock(uuid);
    await logseq.Editor.exitEditingMode();
    await pin([{ uuid, title: blockTitle(block) }]);
  });

  logseq.DB.onChanged(({ blocks }) => {
    const uuids = blocks.map((block) => block.uuid).filter((uuid): uuid is string => typeof uuid === 'string' && uuid !== '');
    if (nativeAiModel() !== null) {
      void nativeAiForActiveGraph().then((automation) => automation.enqueue(uuids)).catch((error) => console.warn('[Logseq AI] native @ai setup failed', error));
    } else if (bridgeAiModel()) {
      bridgeAi.noteChanged(blocks.map((block) => ({ uuid: block.uuid, text: (block as { title?: unknown; content?: unknown }).title ?? (block as { content?: unknown }).content })));
    }
    // Do not wake the model merely because a graph changes: only record what
    // an explicitly built index is missing.
    if (activeNativeRag && uuids.length > 0) void activeNativeRag.changes.noteChanged(uuids);
  });

  // Native graph state follows Logseq's graph boundary; the Bridge remains a
  // separate explicit CLI/MCP integration and is never selected here.
  logseq.App.onCurrentGraphChanged(() => {
    syncPrivacyQuietly();
    dropNativeRag();
    nativeAi?.automation.stop();
    nativeAi = null;
    setNativeModelStatus('rag', { state: 'idle', phase: 'download', detail: 'Not built for the newly active graph yet.' });
    refreshNativePrivacy(doc);
    const follow = (): void => {
      void showSettings();
    };
    follow();
    setTimeout(follow, 2000);
  });

  logseq.App.onRouteChanged(async () => {
    panel?.setCurrentPage(await editor.currentPage().catch(() => null));
  });
  logseq.onSettingsChanged((next: PluginSettings, prev: PluginSettings) => {
    applySettings(next);
    // A new URL/token needs a new connection; side/size only move the panel (no chat reload).
    if (CONNECTION_KEYS.some((settingKey) => next?.[settingKey] !== prev?.[settingKey])) void rebuild();
    else if (next?.panelSide !== prev?.panelSide || next?.panelSize !== prev?.panelSize) mount?.setSide(panelSideFromSettings(currentSettings()), panelSizeFromSettings(currentSettings()));
  });
  logseq.beforeunload(async () => {
    stopNativePrivacy();
    stopApiKeySettings();
    stopNativeModelSettings();
    activeNativeRag?.changes.stop();
    nativeAi?.automation.stop();
    gpuWorker?.dispose();
    ragStore?.terminate();
    channels.stop();
    panel?.destroy();
    mount?.destroy();
    logseq.provideStyle({ key: 'lsai-panel', style: '' });
  });

  channels.start();
  void showSettings();
  if (currentSettings().panelOpen) await open();
  console.info('[logseq-ai] ready; plugin origin =', globalThis.location.origin);
}
