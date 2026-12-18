import { probeWebGpu } from './gpu-probe.ts';
import { isGpuWorkerRequest, MAX_WORKER_ERROR_CHARS } from './gpu-worker-protocol.ts';
import type { GpuWorkerReply, GpuWorkerRequest, GpuWorkerResult } from './gpu-worker-protocol.ts';
import { errorMessage } from '../../../../core/src/shared/errors.ts';
import {
  createNativeChatTokenCounter,
  createNativeHuggingFaceEmbedder,
  createNativeHuggingFaceGenerator,
  nativeChatModel,
  NATIVE_RAG_EMBEDDING_MODEL,
  NATIVE_TRANSFORMERS_CACHE_KEY,
} from './native-huggingface-runtime.ts';
import type {
  NativeChatGeneration,
  NativeChatTokenCounter,
  NativeHuggingFaceGenerator,
  NativeModelProgress,
} from './native-huggingface-runtime.ts';
import { MAX_GPU_WORKER_TEXT_CHARS } from './gpu-worker-protocol.ts';
import { createCohereSpeechTranscriber } from './native-cohere-speech-runtime.ts';
import { createNativeSpeechTranscriber } from './native-speech-runtime.ts';
import type { NativeSpeechTranscriber } from './native-speech-runtime.ts';
import { nativeSpeechModel } from '../speech/speech-models.ts';
import { createLogger } from '../../shared/logger.ts';
import { MAX_ERROR_TEXT_CHARS } from '../../../../core/src/shared/text-limits.ts';

const workerLog = createLogger('native-worker');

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
let nativeSpeech: NativeSpeechTranscriber | null = null;
let nativeSpeechModelId: string | null = null;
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

const isCount = (value: unknown): boolean => Number.isSafeInteger(value) && (value as number) >= 0;

/** Which reported numbers reach the panel, and when each is sound. */
const PROGRESS_NUMBERS = {
  loaded: (value) => Number.isFinite(value),
  total: (value) => Number.isFinite(value),
  progress: (value) => Number.isFinite(value),
  tokens: isCount,
  elapsedMs: (value) => Number.isFinite(value) && (value as number) >= 0,
} satisfies Partial<Record<keyof NativeModelProgress, (value: unknown) => boolean>>;

const PROGRESS_TEXTS = ['file', 'detail'] as const;

/** Keeps only the known, well-formed fields of a progress report. */
function cleanProgress(progress: NativeModelProgress): NativeModelProgress {
  const clean: NativeModelProgress = { status: progress.status };

  for (const key of Object.keys(PROGRESS_NUMBERS) as (keyof typeof PROGRESS_NUMBERS)[]) {
    const value = progress[key];
    if (value !== undefined && PROGRESS_NUMBERS[key](value)) clean[key] = value;
  }

  for (const key of PROGRESS_TEXTS) {
    const value = progress[key];
    if (typeof value === 'string') clean[key] = value.slice(0, MAX_ERROR_TEXT_CHARS);
  }

  return clean;
}

function progressFor(requestId: string): (progress: NativeModelProgress) => void {
  return (progress) => {
    if (!progress || typeof progress.status !== 'string' || progress.status === '') return;

    worker.postMessage({ id: requestId, type: 'progress', progress: cleanProgress(progress) });
  };
}

/** Delete just one fixed model's remote assets, never the user's other browser caches. */
async function clearCachedNativeModel(modelId: string): Promise<void> {
  if (!('caches' in globalThis)) return;

  const cache = await globalThis.caches.open(NATIVE_TRANSFORMERS_CACHE_KEY);
  const prefix = `/${modelId}/resolve/`;
  const entries = await cache.keys();
  await Promise.all(
    entries.map(async (entry) => {
      let url: URL;

      try {
        url = new URL(entry.url);
      } catch {
        return;
      }

      if (url.protocol === 'https:' && url.hostname === 'huggingface.co' && url.pathname.startsWith(prefix)) {
        await cache.delete(entry);
      }
    }),
  );
}

/**
 * Frees the voice model's GPU memory; its files stay in the cache. True when
 * one was loaded: speech holds the GPU alone, so the worker now holds no model.
 */
async function releaseNativeSpeech(): Promise<boolean> {
  const speech = nativeSpeech;
  nativeSpeech = null;
  nativeSpeechModelId = null;
  await speech?.dispose();
  return speech !== null;
}

function releaseNativeRag(): void {
  nativeRagEmbedder?.dispose();
  nativeRagEmbedder = null;
}

function releaseNativeChat(): void {
  nativeChatGenerator?.dispose();
  nativeChatGenerator = null;
  nativeChatModelId = null;
}

/**
 * The two Qwen ONNX graphs are large enough that keeping both WebGPU sessions
 * resident can fail on otherwise capable machines. Disk/browser-cache assets
 * stay intact; only the inactive GPU session is released.
 */

async function activateNativeRag(
  onProgress?: (progress: NativeModelProgress) => void,
): Promise<NonNullable<typeof nativeRagEmbedder>> {
  await releaseNativeSpeech();
  releaseNativeChat();
  nativeRagEmbedder ??= await createNativeHuggingFaceEmbedder({ wasm: wasmPath, mjs: wasmFactoryPath }, onProgress);
  return nativeRagEmbedder;
}

async function activateNativeChat(
  modelId: string,
  onProgress?: (progress: NativeModelProgress) => void,
): Promise<NonNullable<typeof nativeChatGenerator>> {
  const model = nativeChatModel(modelId);
  if (!model) throw new Error('unknown approved native chat model');

  await releaseNativeSpeech();
  releaseNativeRag();
  if (nativeChatModelId !== model.id) releaseNativeChat();

  nativeChatGenerator ??= await createNativeHuggingFaceGenerator(
    model,
    { wasm: wasmPath, mjs: wasmFactoryPath },
    onProgress,
  );
  nativeChatModelId = model.id;
  return nativeChatGenerator;
}

function createSpeechTranscriber(
  modelId: string,
  onProgress?: (progress: NativeModelProgress) => void,
): Promise<NativeSpeechTranscriber> {
  const model = nativeSpeechModel(modelId);
  if (!model) throw new Error('unknown voice model');

  const paths = { wasm: wasmPath, mjs: wasmFactoryPath };
  return model.family === 'cohere'
    ? createCohereSpeechTranscriber(paths, onProgress)
    : createNativeSpeechTranscriber(paths, onProgress);
}

/**
 * Speech, like the other models, holds the GPU alone: loading it releases the
 * chat and RAG sessions, and the other voice model when the setting changed.
 */
async function activateNativeSpeech(
  modelId: string,
  onProgress?: (progress: NativeModelProgress) => void,
): Promise<NativeSpeechTranscriber> {
  releaseNativeChat();
  releaseNativeRag();
  if (nativeSpeechModelId !== modelId) await releaseNativeSpeech();

  nativeSpeech ??= await createSpeechTranscriber(modelId, onProgress);
  nativeSpeechModelId = modelId;
  return nativeSpeech;
}

/** The worker owns the individual WebGPU batches; callers see one bounded job. */
async function embedNativeRagBatched(
  texts: readonly string[],
  onProgress?: (progress: NativeModelProgress) => void,
): Promise<number[][]> {
  const embedding = await activateNativeRag(onProgress);
  const vectors: number[][] = [];

  for (let index = 0; index < texts.length; index += NATIVE_RAG_GPU_BATCH_SIZE) {
    const batch = texts.slice(index, index + NATIVE_RAG_GPU_BATCH_SIZE);
    vectors.push(...(await embedding.embed(batch)));
    onProgress?.({ status: 'rag:embedding', progress: (index + batch.length) / texts.length });
  }

  return vectors;
}

function postReplyText(id: string, text: string): void {
  for (let start = 0; start < text.length; start += MAX_GPU_WORKER_TEXT_CHARS) {
    worker.postMessage({ id, type: 'text', text: text.slice(start, start + MAX_GPU_WORKER_TEXT_CHARS) });
  }
}

function assertNotInterrupted(id: string): void {
  if (abortedBeforeStart(id)) throw new Error('The request was aborted.');
}

async function generateChat(request: RequestOf<'generate-chat'>): Promise<NativeChatGeneration> {
  const progress = progressFor(request.id);
  workerLog.info('generate-chat', {
    messages: request.messages.length,
    messageChars: request.messages.reduce((total, message) => total + message.content.length, 0),
    tools: request.tools?.length ?? 0,
  });
  assertNotInterrupted(request.id);
  progress({ status: 'generation:worker-activate-chat' });
  const chat = await activateNativeChat(request.model, progress);
  assertNotInterrupted(request.id);
  progress({ status: 'generation:worker-chat-active' });

  try {
    const result = await chat.generate(request.messages, request.tools, {
      onProgress: progress,
      ...(request.images === undefined ? {} : { images: request.images }),
      onText: (text) => postReplyText(request.id, text),
      onInterruptible: (interrupt) => {
        activeGeneration = { id: request.id, interrupt };
      },
    });
    progress({ status: 'generation:worker-result' });
    return result;
  } finally {
    if (activeGeneration?.id === request.id) activeGeneration = null;
  }
}

type RequestOf<Type extends GpuWorkerRequest['type']> = Extract<GpuWorkerRequest, { type: Type }>;
type QueuedType = Exclude<GpuWorkerRequest['type'], 'interrupt-chat'>;
type QueuedRequest = RequestOf<QueuedType>;

/** One answer per queued request type; the returned value is posted as its result. */
const ANSWERS: { [Type in QueuedType]: (request: RequestOf<Type>) => Promise<GpuWorkerResult> } = {
  probe: () => probeWebGpu(),
  'prepare-rag-model': async ({ id }) => {
    await activateNativeRag(progressFor(id));
    return null;
  },
  'prepare-chat-model': async ({ id, model }) => {
    await activateNativeChat(model, progressFor(id));
    return null;
  },
  'reinstall-rag-model': async () => {
    releaseNativeRag();
    await clearCachedNativeModel(NATIVE_RAG_EMBEDDING_MODEL.id);
    return null;
  },
  'reinstall-chat-model': async ({ model }) => {
    releaseNativeChat();
    tokenCounters.delete(model);
    await clearCachedNativeModel(model);
    return null;
  },
  'release-chat-model': () => {
    releaseNativeChat();
    return Promise.resolve(null);
  },
  'embed-rag-batched': ({ id, texts }) => embedNativeRagBatched(texts, progressFor(id)),
  'prepare-speech-model': async ({ id, model }) => {
    await activateNativeSpeech(model, progressFor(id));
    return null;
  },
  'release-speech-model': () => releaseNativeSpeech(),
  'transcribe-speech': async ({ id, model, samples }) =>
    (await activateNativeSpeech(model, progressFor(id))).transcribe(samples),
  'count-chat-tokens': async ({ model, messages, tools, images }) =>
    (await tokenCounterFor(model)).count(messages, tools, images),
  'generate-chat': generateChat,
};

async function handleRequest(request: QueuedRequest): Promise<void> {
  try {
    workerLog.info('request', { id: request.id, type: request.type });
    // The table pairs each type with its own request; TypeScript cannot follow that through the lookup.
    const answer = ANSWERS[request.type] as (queued: QueuedRequest) => Promise<GpuWorkerResult>;
    worker.postMessage({ id: request.id, ok: true, result: await answer(request) });
  } catch (error) {
    const message = errorMessage(error, 'GPU worker failed').slice(0, MAX_WORKER_ERROR_CHARS);
    workerLog.error('request failed', { id: request.id, type: request.type, error: message });
    worker.postMessage({ id: request.id, ok: false, error: message });
  }
}

/** Stops the running generation, or remembers that a queued one was stopped. */
function interruptGeneration(target: string): void {
  if (activeGeneration?.id === target) {
    activeGeneration.interrupt();
    return;
  }

  interruptedBeforeStart.add(target);

  while (interruptedBeforeStart.size > MAX_REMEMBERED_INTERRUPTS) {
    interruptedBeforeStart.delete(interruptedBeforeStart.values().next().value as string);
  }
}

worker.addEventListener('message', (event) => {
  if (!isGpuWorkerRequest(event.data)) return;

  const request = event.data;

  // Stop must reach a generation that is running now, so it never waits in
  // the queue behind the very request it is meant to end.
  if (request.type === 'interrupt-chat') {
    interruptGeneration(request.target);
    return;
  }

  // Pipeline loading, embedding, release, and reconfiguration mutate one
  // runtime. Serialize them so a late release cannot tear down another request.
  queue = queue.then(
    () => handleRequest(request),
    () => handleRequest(request),
  );
});
