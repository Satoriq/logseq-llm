import { isGpuProbe } from './gpu-probe.ts';
import type { GpuProbe } from './gpu-probe.ts';
import { isGpuWorkerReply } from './gpu-worker-protocol.ts';
import type { GpuWorkerRequest } from './gpu-worker-protocol.ts';
import { assertLocalEmbeddingTexts } from './embedding-input.ts';
import { NATIVE_CHAT_MODEL } from './native-huggingface-runtime.ts';
import type { NativeChatGeneration, NativeChatImage, NativeChatMessage, NativeModelProgress, NativeToolDefinition } from './native-huggingface-runtime.ts';

type GpuWorkerRequestWithoutId =
  | { type: 'probe' }
  | { type: 'prepare-rag-model' }
  | { type: 'prepare-chat-model'; model: string }
  | { type: 'reinstall-rag-model' }
  | { type: 'reinstall-chat-model'; model: string }
  | { type: 'release-chat-model' }
  | { type: 'embed-rag-batched'; texts: string[] }
  | { type: 'generate-chat'; model: string; messages: NativeChatMessage[]; tools?: NativeToolDefinition[]; images?: NativeChatImage[] }
  | { type: 'count-chat-tokens'; model: string; messages: NativeChatMessage[]; tools?: NativeToolDefinition[]; images?: NativeChatImage[] };

export type NativeChatGenerationControls = {
  /** Aborting posts an interrupt, so the worker stops generating instead of finishing unseen. */
  signal?: AbortSignal;
  /** Visible reply text as the worker streams it. */
  onText?: (text: string) => void;
  /** Images attached to the current question (Qwen3.5 only). */
  images?: readonly NativeChatImage[];
};

function copyImages(images: readonly NativeChatImage[] | undefined): { images?: NativeChatImage[] } {
  return images === undefined || images.length === 0 ? {} : { images: images.map((image) => ({ mediaType: image.mediaType, data: image.data })) };
}

function copyMessages(messages: readonly NativeChatMessage[]): NativeChatMessage[] {
  return messages.map((message) => ({
    ...message,
    ...(message.toolCalls === undefined
      ? {}
      : { toolCalls: message.toolCalls.map((call) => ({ function: { name: call.function.name, arguments: { ...call.function.arguments } } })) }),
  }));
}

function copyTools(tools: readonly NativeToolDefinition[] | undefined): { tools?: NativeToolDefinition[] } {
  return tools === undefined
    ? {}
    : { tools: tools.map((tool) => ({ type: 'function', function: { name: tool.function.name, description: tool.function.description, parameters: { ...tool.function.parameters } } })) };
}

export interface GpuWorkerLike {
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'error', listener: (event: { message?: string }) => void): void;
  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: 'error', listener: (event: { message?: string }) => void): void;
  postMessage(message: GpuWorkerRequest): void;
  terminate(): void;
}

type WorkerResult = GpuProbe | number[][] | number | NativeChatGeneration | null;

type Pending = {
  resolve: (result: WorkerResult) => void;
  reject: (error: Error) => void;
};

function isEmbeddingResult(value: unknown, expectedCount: number): value is number[][] {
  if (!Array.isArray(value) || value.length !== expectedCount) return false;
  const dimensions = value[0]?.length;
  return (
    (expectedCount === 0 || (typeof dimensions === 'number' && dimensions > 0)) &&
    value.every(
      (vector) =>
        Array.isArray(vector) &&
        vector.length === dimensions &&
        vector.every((coordinate) => typeof coordinate === 'number' && Number.isFinite(coordinate)),
    )
  );
}

/**
 * Keeps GPU work in a worker and centralizes cancellation. Later inference
 * requests use this same protocol; the initial request is only a capability
 * probe, so it cannot download or execute a model.
 */
export class GpuWorkerClient {
  #worker: GpuWorkerLike;
  #pending = new Map<string, Pending>();
  #progress = new Map<string, (progress: NativeModelProgress) => void>();
  #text = new Map<string, (text: string) => void>();
  #sequence = 0;
  #disposed = false;
  #failure: Error | null = null;

  #onMessage = (event: { data: unknown }): void => {
    if (!isGpuWorkerReply(event.data)) return;
    const reply = event.data;
    if ('type' in reply) {
      if (reply.type === 'progress') this.#progress.get(reply.id)?.(reply.progress);
      else if (reply.type === 'text') this.#text.get(reply.id)?.(reply.text);
      return;
    }
    const pending = this.#pending.get(reply.id);
    if (!pending) return;
    this.#pending.delete(reply.id);
    this.#progress.delete(reply.id);
    this.#text.delete(reply.id);
    if (reply.ok) pending.resolve(reply.result);
    else pending.reject(new Error(reply.error));
  };

  #onError = (event: { message?: string }): void => {
    const error = new Error(event.message?.trim() || 'GPU worker stopped unexpectedly.');
    this.#failure = error;
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
    this.#progress.clear();
    this.#text.clear();
  };

  constructor(worker: GpuWorkerLike) {
    this.#worker = worker;
    worker.addEventListener('message', this.#onMessage);
    worker.addEventListener('error', this.#onError);
  }

  #nextId(): string {
    return 'gpu-' + String(++this.#sequence);
  }

  #request(message: GpuWorkerRequestWithoutId, onProgress?: (progress: NativeModelProgress) => void, onText?: (text: string) => void, id = this.#nextId()): Promise<WorkerResult> {
    if (this.#disposed) return Promise.reject(new Error('GPU worker is unavailable.'));
    if (this.#failure) return Promise.reject(this.#failure);
    return new Promise<WorkerResult>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      if (onProgress) this.#progress.set(id, onProgress);
      if (onText) this.#text.set(id, onText);
      this.#worker.postMessage({ id, ...message } as GpuWorkerRequest);
    });
  }

  async probe(): Promise<GpuProbe> {
    const result = await this.#request({ type: 'probe' });
    if (!isGpuProbe(result)) throw new Error('GPU worker returned an invalid readiness result.');
    return result;
  }

  async prepareNativeRagModel(onProgress?: (progress: NativeModelProgress) => void): Promise<void> {
    const result = await this.#request({ type: 'prepare-rag-model' }, onProgress);
    if (result !== null) throw new Error('GPU worker returned an invalid RAG model preparation result.');
  }

  async prepareNativeChatModel(model = NATIVE_CHAT_MODEL.id, onProgress?: (progress: NativeModelProgress) => void): Promise<void> {
    const result = await this.#request({ type: 'prepare-chat-model', model }, onProgress);
    if (result !== null) throw new Error('GPU worker returned an invalid chat model preparation result.');
  }

  /** Removes only the fixed embedding model's Cache Storage entries. */
  async reinstallNativeRagModel(): Promise<void> {
    const result = await this.#request({ type: 'reinstall-rag-model' });
    if (result !== null) throw new Error('GPU worker returned an invalid RAG reinstall result.');
  }

  /** Removes only the fixed chat model's Cache Storage entries. */
  async reinstallNativeChatModel(model = NATIVE_CHAT_MODEL.id): Promise<void> {
    const result = await this.#request({ type: 'reinstall-chat-model', model });
    if (result !== null) throw new Error('GPU worker returned an invalid chat-model reinstall result.');
  }

  async releaseNativeChatModel(): Promise<void> {
    const result = await this.#request({ type: 'release-chat-model' });
    if (result !== null) throw new Error('GPU worker returned an invalid chat-model release result.');
  }

  /**
   * Lets the worker process a bounded logical RAG job as several safe GPU
   * batches. This avoids a renderer message round trip after every two notes
   * when Logseq is backgrounded.
   */
  async embedRagBatched(texts: readonly string[]): Promise<number[][]> {
    assertLocalEmbeddingTexts(texts);
    const result = await this.#request({ type: 'embed-rag-batched', texts: [...texts] });
    if (!isEmbeddingResult(result, texts.length)) throw new Error('GPU worker returned an invalid batched RAG embedding result.');
    return result;
  }

  async generateChat(model: string, messages: readonly NativeChatMessage[], tools?: readonly NativeToolDefinition[], onProgress?: (progress: NativeModelProgress) => void, controls: NativeChatGenerationControls = {}): Promise<NativeChatGeneration> {
    if (messages.length === 0) throw new Error('Native chat requires at least one message.');
    const id = this.#nextId();
    const interrupt = (): void => {
      if (this.#disposed || this.#failure || !this.#pending.has(id)) return;
      // Not a tracked request: the worker answers the generation itself.
      this.#worker.postMessage({ id: this.#nextId(), type: 'interrupt-chat', target: id });
    };
    const result = this.#request({ type: 'generate-chat', model, messages: copyMessages(messages), ...copyTools(tools), ...copyImages(controls.images) }, onProgress, controls.onText, id);
    controls.signal?.addEventListener('abort', interrupt, { once: true });
    if (controls.signal?.aborted) interrupt();
    let generation: WorkerResult;
    try {
      generation = await result;
    } finally {
      controls.signal?.removeEventListener('abort', interrupt);
    }
    const candidate = generation as NativeChatGeneration | null;
    if (!candidate || typeof candidate !== 'object' || !Array.isArray(candidate.toolCalls) || typeof candidate.text !== 'string') throw new Error('GPU worker returned an invalid native chat result.');
    return {
      text: candidate.text,
      ...(typeof candidate.thinking === 'string' ? { thinking: candidate.thinking } : {}),
      toolCalls: candidate.toolCalls,
      ...(candidate.truncated === true ? { truncated: true } : {}),
      ...(candidate.interrupted === true ? { interrupted: true } : {}),
    };
  }

  /** Exact prompt size under the model's own chat template (tools included). */
  async countChatTokens(model: string, messages: readonly NativeChatMessage[], tools?: readonly NativeToolDefinition[], images?: readonly NativeChatImage[]): Promise<number> {
    if (messages.length === 0) throw new Error('Native chat requires at least one message.');
    const result = await this.#request({ type: 'count-chat-tokens', model, messages: copyMessages(messages), ...copyTools(tools), ...copyImages(images) });
    if (typeof result !== 'number' || !Number.isSafeInteger(result) || result < 1) throw new Error('GPU worker returned an invalid token count.');
    return result;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#worker.removeEventListener('message', this.#onMessage);
    this.#worker.removeEventListener('error', this.#onError);
    const error = new Error('GPU worker was stopped.');
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
    this.#progress.clear();
    this.#text.clear();
    this.#worker.terminate();
  }
}

export function startGpuWorker(): GpuWorkerClient {
  const worker = new Worker(new URL('./gpu-worker.ts', import.meta.url), { type: 'module' }) as unknown as GpuWorkerLike;
  return new GpuWorkerClient(worker);
}
