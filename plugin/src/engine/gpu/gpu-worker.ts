import { probeWebGpu } from './gpu-probe.ts';
import { isGpuWorkerRequest } from './gpu-worker-protocol.ts';
import type { GpuWorkerReply } from './gpu-worker-protocol.ts';
import { createNativeChatTokenCounter, createNativeHuggingFaceEmbedder, createNativeHuggingFaceGenerator, nativeChatModel, NATIVE_RAG_EMBEDDING_MODEL, NATIVE_TRANSFORMERS_CACHE_KEY } from './native-huggingface-runtime.ts';
import type { NativeChatTokenCounter, NativeHuggingFaceGenerator, NativeModelProgress } from './native-huggingface-runtime.ts';
import { MAX_GPU_WORKER_TEXT_CHARS } from './gpu-worker-protocol.ts';

type WorkerScope = {
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  postMessage(message: GpuWorkerReply): void;
};

const worker = globalThis as unknown as WorkerScope;
// Transformers.js imports ONNX Runtime's WebGPU entry point. In the installed
// ONNX Runtime build that entry point requires the matching Asyncify artifacts;
// the plain WASM pair has no `webgpuInit`, which made native Qwen fail before a
// model asset could be loaded.
const wasmPath = new URL('onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm', import.meta.url).toString();
const wasmFactoryPath = new URL('onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs', import.meta.url).toString();
let nativeRagEmbedder: { embed(texts: readonly string[]): Promise<number[][]>; dispose(): void } | null = null;
let nativeChatGenerator: NativeHuggingFaceGenerator | null = null;
let nativeChatModelId: string | null = null;
const NATIVE_RAG_GPU_BATCH_SIZE = 2;
/** Tokenizer-only counters: counting a prompt never swaps WebGPU sessions. */
const tokenCounters = new Map<string, Promise<NativeChatTokenCounter>>();
/** The generation an interrupt can stop right now. */
let activeGeneration: { id: string; interrupt: () => void } | null = null;
/** Interrupts that arrived before their generation left the queue (bounded). */
const interruptedBeforeStart = new Set<string>();
const MAX_REMEMBERED_INTERRUPTS = 64;

let queue = Promise.resolve();

function tokenCounterFor(modelId: string): Promise<NativeChatTokenCounter> {
  const model = nativeChatModel(modelId);
  if (!model) return Promise.reject(new Error('unknown approved native chat model'));
  let counter = tokenCounters.get(model.id);
  if (!counter) {
    counter = createNativeChatTokenCounter(model, { wasm: wasmPath, mjs: wasmFactoryPath });
    tokenCounters.set(model.id, counter);
    // A failed load (for example offline before the first download) may be retried.
    counter.catch(() => tokenCounters.delete(model.id));
  }
  return counter;
}

function abortedBeforeStart(id: string): boolean {
  return interruptedBeforeStart.delete(id);
}

function progressFor(requestId: string): (progress: NativeModelProgress) => void {
  return (progress) => {
    if (!progress || typeof progress.status !== 'string' || progress.status === '') return;
    worker.postMessage({ id: requestId, type: 'progress', progress: {
      status: progress.status,
      ...(typeof progress.file === 'string' ? { file: progress.file.slice(0, 300) } : {}),
      ...(typeof progress.loaded === 'number' && Number.isFinite(progress.loaded) ? { loaded: progress.loaded } : {}),
      ...(typeof progress.total === 'number' && Number.isFinite(progress.total) ? { total: progress.total } : {}),
      ...(typeof progress.progress === 'number' && Number.isFinite(progress.progress) ? { progress: progress.progress } : {}),
      ...(typeof progress.tokens === 'number' && Number.isSafeInteger(progress.tokens) && progress.tokens >= 0 ? { tokens: progress.tokens } : {}),
      ...(typeof progress.elapsedMs === 'number' && Number.isFinite(progress.elapsedMs) && progress.elapsedMs >= 0 ? { elapsedMs: progress.elapsedMs } : {}),
      ...(typeof progress.detail === 'string' ? { detail: progress.detail.slice(0, 300) } : {}),
    } });
  };
}

/** Delete just one fixed model's remote assets, never the user's other browser caches. */
async function clearCachedNativeModel(modelId: string): Promise<void> {
  if (!('caches' in globalThis)) return;
  const cache = await globalThis.caches.open(NATIVE_TRANSFORMERS_CACHE_KEY);
  const prefix = `/${modelId}/resolve/`;
  const entries = await cache.keys();
  await Promise.all(entries.map(async (entry) => {
    let url: URL;
    try {
      url = new URL(entry.url);
    } catch {
      return;
    }
    if (url.protocol === 'https:' && url.hostname === 'huggingface.co' && url.pathname.startsWith(prefix)) await cache.delete(entry);
  }));
}

/**
 * The two Qwen ONNX graphs are large enough that keeping both WebGPU sessions
 * resident can fail on otherwise capable machines. Disk/browser-cache assets
 * stay intact; only the inactive GPU session is released.
 */
async function activateNativeRag(onProgress?: (progress: NativeModelProgress) => void): Promise<NonNullable<typeof nativeRagEmbedder>> {
  nativeChatGenerator?.dispose();
  nativeChatGenerator = null;
  nativeRagEmbedder ??= await createNativeHuggingFaceEmbedder({ wasm: wasmPath, mjs: wasmFactoryPath }, onProgress);
  return nativeRagEmbedder;
}

async function activateNativeChat(modelId: string, onProgress?: (progress: NativeModelProgress) => void): Promise<NonNullable<typeof nativeChatGenerator>> {
  const model = nativeChatModel(modelId);
  if (!model) throw new Error('unknown approved native chat model');
  nativeRagEmbedder?.dispose();
  nativeRagEmbedder = null;
  if (nativeChatGenerator && nativeChatModelId !== model.id) {
    nativeChatGenerator.dispose();
    nativeChatGenerator = null;
    nativeChatModelId = null;
  }
  nativeChatGenerator ??= await createNativeHuggingFaceGenerator(model, { wasm: wasmPath, mjs: wasmFactoryPath }, onProgress);
  nativeChatModelId = model.id;
  return nativeChatGenerator;
}

/** The worker owns the individual WebGPU batches; callers see one bounded job. */
async function embedNativeRagBatched(texts: readonly string[], onProgress?: (progress: NativeModelProgress) => void): Promise<number[][]> {
  const embedding = await activateNativeRag(onProgress);
  const vectors: number[][] = [];
  for (let index = 0; index < texts.length; index += NATIVE_RAG_GPU_BATCH_SIZE) {
    const batch = texts.slice(index, index + NATIVE_RAG_GPU_BATCH_SIZE);
    vectors.push(...await embedding.embed(batch));
    onProgress?.({ status: 'rag:embedding', progress: (index + batch.length) / texts.length });
  }
  return vectors;
}

async function handle(request: import('./gpu-worker-protocol.ts').GpuWorkerRequest): Promise<void> {
  try {
    console.info('[Logseq AI][native-worker] request', { id: request.id, type: request.type });
    if (request.type === 'probe') {
      worker.postMessage({ id: request.id, ok: true, result: await probeWebGpu() });
      return;
    }
    if (request.type === 'prepare-rag-model') {
      await activateNativeRag(progressFor(request.id));
      worker.postMessage({ id: request.id, ok: true, result: null });
      return;
    }
    if (request.type === 'prepare-chat-model') {
      await activateNativeChat(request.model, progressFor(request.id));
      worker.postMessage({ id: request.id, ok: true, result: null });
      return;
    }
    if (request.type === 'reinstall-rag-model') {
      nativeRagEmbedder?.dispose();
      nativeRagEmbedder = null;
      await clearCachedNativeModel(NATIVE_RAG_EMBEDDING_MODEL.id);
      worker.postMessage({ id: request.id, ok: true, result: null });
      return;
    }
    if (request.type === 'reinstall-chat-model') {
      nativeChatGenerator?.dispose();
      nativeChatGenerator = null;
      nativeChatModelId = null;
      tokenCounters.delete(request.model);
      await clearCachedNativeModel(request.model);
      worker.postMessage({ id: request.id, ok: true, result: null });
      return;
    }
    if (request.type === 'release-chat-model') {
      nativeChatGenerator?.dispose();
      nativeChatGenerator = null;
      nativeChatModelId = null;
      worker.postMessage({ id: request.id, ok: true, result: null });
      return;
    }
    if (request.type === 'embed-rag-batched') {
      worker.postMessage({ id: request.id, ok: true, result: await embedNativeRagBatched(request.texts, progressFor(request.id)) });
      return;
    }
    if (request.type === 'count-chat-tokens') {
      const counter = await tokenCounterFor(request.model);
      worker.postMessage({ id: request.id, ok: true, result: await counter.count(request.messages, request.tools, request.images) });
      return;
    }
    if (request.type === 'generate-chat') {
      const progress = progressFor(request.id);
      console.info('[Logseq AI][native-worker] generate-chat', {
        messages: request.messages.length,
        messageChars: request.messages.reduce((total, message) => total + message.content.length, 0),
        tools: request.tools?.length ?? 0,
      });
      if (abortedBeforeStart(request.id)) throw new Error('The request was aborted.');
      progress({ status: 'generation:worker-activate-chat' });
      const chat = await activateNativeChat(request.model, progress);
      if (abortedBeforeStart(request.id)) throw new Error('The request was aborted.');
      progress({ status: 'generation:worker-chat-active' });
      try {
        const result = await chat.generate(request.messages, request.tools, {
          onProgress: progress,
          ...(request.images === undefined ? {} : { images: request.images }),
          onText: (text) => {
            for (let start = 0; start < text.length; start += MAX_GPU_WORKER_TEXT_CHARS) {
              worker.postMessage({ id: request.id, type: 'text', text: text.slice(start, start + MAX_GPU_WORKER_TEXT_CHARS) });
            }
          },
          onInterruptible: (interrupt) => {
            activeGeneration = { id: request.id, interrupt };
          },
        });
        progress({ status: 'generation:worker-result' });
        worker.postMessage({ id: request.id, ok: true, result });
      } finally {
        if (activeGeneration?.id === request.id) activeGeneration = null;
      }
      return;
    }
    throw new Error('unknown GPU worker request');
  } catch (error) {
    const message = (error instanceof Error && error.message.trim() !== '' ? error.message.trim() : 'GPU worker failed').slice(0, 1000);
    console.error('[Logseq AI][native-worker] request failed', { id: request.id, type: request.type, error: message });
    worker.postMessage({ id: request.id, ok: false, error: message });
  }
}

worker.addEventListener('message', (event) => {
  if (!isGpuWorkerRequest(event.data)) return;
  const request = event.data;
  // Stop must reach a generation that is running now, so it never waits in
  // the queue behind the very request it is meant to end.
  if (request.type === 'interrupt-chat') {
    if (activeGeneration?.id === request.target) {
      activeGeneration.interrupt();
    } else {
      interruptedBeforeStart.add(request.target);
      while (interruptedBeforeStart.size > MAX_REMEMBERED_INTERRUPTS) interruptedBeforeStart.delete(interruptedBeforeStart.values().next().value as string);
    }
    return;
  }
  // Pipeline loading, embedding, release, and reconfiguration mutate one
  // runtime. Serialize them so a late release cannot tear down another request.
  queue = queue.then(() => handle(request), () => handle(request));
});
