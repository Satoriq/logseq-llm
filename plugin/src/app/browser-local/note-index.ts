import { recordWarning } from '../../shared/warning-log/index.ts';
import { displayText } from '../../../../core/src/shared/text-format.ts';
import { errorMessage } from '../../../../core/src/shared/errors.ts';
import { readRecord } from '../../../../core/src/shared/field-readers.ts';
import { NATIVE_RAG_EMBEDDING_MODEL } from '../../engine/gpu/native-huggingface-runtime.ts';
import { NativeRag, NativeRagRefreshScheduler, startRagStoreConnection } from '../../engine/native-rag.ts';
import type { RagStoreConnection } from '../../engine/native-rag.ts';
import { policyFromPluginPrivacySnapshot } from '../../engine/privacy-store/index.ts';
import type { PluginPrivacySnapshot } from '../../engine/privacy-store/index.ts';
import { SdkGraphPort } from '../../engine/sdk-graph/index.ts';
import { log } from '../../shared/logger.ts';
import { activeGraphName, editingState, loadPrivacySnapshot } from '../logseq-host.ts';
import { EMBEDDING_MODEL_NAME, NOTE_INDEX_MESSAGE, NOTE_INDEX_STATUS } from './browser-local-constants.ts';
import type { GpuWorkerSlot } from './gpu-worker-slot.ts';
import { downloadSize } from './model-progress-text.ts';
import type { ModelStatusBoard } from './model-status.ts';
import { NoteIndexProgress } from './note-index-progress.ts';

const GPU_FAILURE =
  /\b(?:webgpu|gpubuffer|buffer mapping|mapasync|failed to allocate memory|failed to call ortrun)\b/iu;

/** One graph's index, with the graph reads and the privacy rules it was made with. */
export type GraphNoteIndex = {
  graph: string;
  rag: NativeRag;
  changes: NativeRagRefreshScheduler;
  nativeGraph: SdkGraphPort;
  policy: ReturnType<typeof policyFromPluginPrivacySnapshot>;
};

type OpenGraph = Pick<GraphNoteIndex, 'graph' | 'nativeGraph' | 'policy'> & { snapshot: PluginPrivacySnapshot };

function isGpuFailure(error: unknown): boolean {
  // A GPU or DOM error from Logseq's own window is not an `instanceof` this window's Error.
  const { name, message } = readRecord(error);
  return GPU_FAILURE.test(typeof error === 'string' ? error : `${displayText(name)} ${displayText(message)}`);
}

/** The note-search index of the graph Logseq shows. */
export class NoteIndex {
  readonly #gpu: GpuWorkerSlot;
  readonly #status: ModelStatusBoard;
  readonly #progress: NoteIndexProgress;
  #active: GraphNoteIndex | null = null;
  // Vectors are parsed, kept and scored in their own worker, never in this frame.
  #store: RagStoreConnection | null = null;
  #storeNames = 0;

  constructor(gpu: GpuWorkerSlot, status: ModelStatusBoard) {
    this.#gpu = gpu;
    this.#status = status;
    this.#progress = new NoteIndexProgress(status);
  }

  async forActiveGraph(): Promise<GraphNoteIndex> {
    const graph = await activeGraphName();
    if (!graph) throw new Error('Native Qwen runtime needs Logseq to have one active DB graph.');
    if (this.#active?.graph === graph) return this.#active;

    const snapshot = await loadPrivacySnapshot(graph);
    const nativeGraph = new SdkGraphPort({ db: logseq.DB, graph });
    const policy = policyFromPluginPrivacySnapshot(snapshot);
    const openGraph = { graph, nativeGraph, policy, snapshot };
    await this.#ensureGraph(openGraph);
    const rag = this.#createRag(openGraph);
    this.#active = { graph, nativeGraph, policy, rag, changes: this.#followChanges(rag) };
    return this.#active;
  }

  /**
   * Do not wake the model merely because a graph changes: only record what
   * an explicitly built index is missing.
   */
  noteChanged(uuids: readonly string[]): void {
    if (uuids.length > 0) void this.#active?.changes.noteChanged(uuids);
  }

  /** Stops the current index's refreshes and frees its vectors (graph or privacy changed). */
  drop(): void {
    const active = this.#active;
    this.#active = null;
    active?.changes.stop();
    void active?.rag.dispose().catch(() => undefined);
  }

  async build(): Promise<void> {
    this.#progress.reset();
    this.#status.set('rag', {
      state: 'working',
      phase: 'download',
      detail: NOTE_INDEX_STATUS.preparing(downloadSize(NATIVE_RAG_EMBEDDING_MODEL.id)),
    });

    try {
      await this.#gpu.get().prepareNativeRagModel(this.#status.progress('rag', EMBEDDING_MODEL_NAME));
      this.#status.set('rag', { state: 'working', phase: 'index', detail: NOTE_INDEX_STATUS.starting });
      const index = await this.forActiveGraph();
      await index.rag.rebuild();
      index.changes.clear();
      this.#status.set('rag', { state: 'ready', phase: 'ready', detail: this.#progress.summary() });
      await logseq.UI.showMsg(NOTE_INDEX_MESSAGE.ready, 'success');
    } catch (error) {
      if (isGpuFailure(error)) this.#gpu.reset('native RAG WebGPU allocation failed');

      await this.#reportFailure('index', errorMessage(error, NOTE_INDEX_STATUS.buildFailed));
    }
  }

  async reinstallModel(): Promise<void> {
    this.#status.set('rag', { state: 'working', phase: 'download', detail: NOTE_INDEX_STATUS.removingModel });

    try {
      // A reinstall is also an explicit recovery action after a device error.
      this.#gpu.reset('manual native RAG reinstall');
      await this.#gpu.get().reinstallNativeRagModel();
      await this.build();
    } catch (error) {
      if (isGpuFailure(error)) this.#gpu.reset('native RAG reinstall WebGPU allocation failed');

      await this.#reportFailure('download', errorMessage(error, NOTE_INDEX_STATUS.reinstallFailed));
    }
  }

  dispose(): void {
    this.#active?.changes.stop();
    this.#store?.terminate();
  }

  async #reportFailure(phase: 'index' | 'download', detail: string): Promise<void> {
    this.#status.set('rag', { state: 'error', phase, detail });
    recordWarning(detail, { source: 'index' });
    await logseq.UI.showMsg(NOTE_INDEX_MESSAGE.failed(detail), 'error');
  }

  async #ensureGraph({ graph, nativeGraph }: OpenGraph): Promise<void> {
    if ((await activeGraphName()) !== graph) {
      throw new Error('The active graph changed while native RAG was running.');
    }

    const readiness = await nativeGraph.readiness();
    if (!readiness.supported) throw new Error('Native RAG requires the Logseq DB graph schema.');
  }

  #createRag(openGraph: OpenGraph): NativeRag {
    const { graph, nativeGraph, policy, snapshot } = openGraph;
    this.#store ??= startRagStoreConnection();
    this.#storeNames += 1;
    return new NativeRag({
      graphName: graph,
      graph: nativeGraph,
      policy,
      storage: logseq.FileStorage,
      embed: async (texts, onEmbedded) => this.#gpu.get().embedRagBatched(texts, onEmbedded),
      // The worker keeps its physical WebGPU batches at two texts. Sending a
      // small logical group to it keeps a long build moving when Electron
      // throttles this plugin frame in the background.
      embedJobSize: 32,
      ensureGraph: () => this.#ensureGraph(openGraph),
      policyUpdatedAt: snapshot.updatedAt,
      bannedWords: () => Promise.resolve(snapshot.bannedWords),
      onProgress: (progress) => this.#progress.report(progress),
      // A fresh name per index: a replaced index can never touch its successor's vectors.
      vectors: this.#store.store(`rag-${this.#storeNames}`),
    });
  }

  /**
   * A graph edit never rebuilds the whole index: once the user has been idle
   * (and is not typing in a block), only the changed pages are re-chunked,
   * and only fragments whose text changed are embedded again.
   */
  #followChanges(rag: NativeRag): NativeRagRefreshScheduler {
    return new NativeRagRefreshScheduler({
      hasIndex: () => rag.hasIndex(),
      refresh: (uuids) => rag.refresh(uuids),
      isEditing: async () => (await editingState()) !== false,
      onPending: (count) => {
        if (this.#status.current.rag.state === 'working') return;

        this.#status.set('rag', {
          state: 'ready',
          phase: 'ready',
          detail: count === 0 ? NOTE_INDEX_STATUS.upToDate : NOTE_INDEX_STATUS.pending(count),
        });
      },
      onError: (error) => log.warn('native RAG change tracking failed', error),
    });
  }
}
