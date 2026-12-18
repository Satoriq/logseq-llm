import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GpuWorkerClient } from '../src/engine/gpu/gpu-worker-client.ts';
import type { GpuWorkerLike } from '../src/engine/gpu/gpu-worker-client.ts';
import type { GpuWorkerRequest } from '../src/engine/gpu/gpu-worker-protocol.ts';
import { NATIVE_CHAT_MODEL } from '../src/engine/gpu/native-huggingface-runtime.ts';
import { COHERE_SPEECH_MODEL } from '../src/engine/speech/cohere-speech-constants.ts';
import { PARAKEET_SPEECH_MODEL } from '../src/engine/speech/speech-constants.ts';

class FakeWorker implements GpuWorkerLike {
  readonly messages: GpuWorkerRequest[] = [];
  #messageListeners = new Set<(event: { data: unknown }) => void>();
  #errorListeners = new Set<(event: { message?: string }) => void>();
  terminated = false;

  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(type: 'error', listener: (event: { message?: string }) => void): void;
  addEventListener(
    type: 'message' | 'error',
    listener: ((event: { data: unknown }) => void) | ((event: { message?: string }) => void),
  ): void {
    if (type === 'message') this.#messageListeners.add(listener as (event: { data: unknown }) => void);
    else this.#errorListeners.add(listener as (event: { message?: string }) => void);
  }

  removeEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: 'error', listener: (event: { message?: string }) => void): void;
  removeEventListener(
    type: 'message' | 'error',
    listener: ((event: { data: unknown }) => void) | ((event: { message?: string }) => void),
  ): void {
    if (type === 'message') this.#messageListeners.delete(listener as (event: { data: unknown }) => void);
    else this.#errorListeners.delete(listener as (event: { message?: string }) => void);
  }

  postMessage(message: GpuWorkerRequest): void {
    this.messages.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  reply(data: unknown): void {
    for (const listener of this.#messageListeners) listener({ data });
  }
}

test('GPU worker client pairs a readiness reply with its request', async () => {
  const worker = new FakeWorker();
  const client = new GpuWorkerClient(worker);
  const pending = client.probe();
  assert.deepEqual(worker.messages, [{ id: 'gpu-1', type: 'probe' }]);
  worker.reply({
    id: 'gpu-1',
    ok: true,
    result: {
      status: 'available',
      features: [],
      desiredFeatures: [],
      missingFeatures: [],
      limits: {},
      detail: 'ready',
    },
  });
  assert.equal((await pending).detail, 'ready');
  client.dispose();
  assert.equal(worker.terminated, true);
});

test('GPU worker client rejects a malformed readiness payload', async () => {
  const worker = new FakeWorker();
  const client = new GpuWorkerClient(worker);
  const pending = client.probe();
  worker.reply({
    id: 'gpu-1',
    ok: true,
    result: { status: 'available', features: [], desiredFeatures: [], missingFeatures: [], limits: {}, detail: '' },
  });
  await assert.rejects(() => pending, /invalid readiness result/);
  client.dispose();
});

test('native chat and RAG preparation are distinct worker requests', async () => {
  const worker = new FakeWorker();
  const client = new GpuWorkerClient(worker);
  const rag = client.prepareNativeRagModel();
  assert.deepEqual(worker.messages, [{ id: 'gpu-1', type: 'prepare-rag-model' }]);
  worker.reply({ id: 'gpu-1', ok: true, result: null });
  await rag;
  const chat = client.prepareNativeChatModel();
  assert.deepEqual(worker.messages.at(-1), { id: 'gpu-2', type: 'prepare-chat-model', model: NATIVE_CHAT_MODEL.id });
  worker.reply({ id: 'gpu-2', ok: true, result: null });
  await chat;
  const releaseChat = client.releaseNativeChatModel();
  assert.deepEqual(worker.messages.at(-1), { id: 'gpu-3', type: 'release-chat-model' });
  worker.reply({ id: 'gpu-3', ok: true, result: null });
  await releaseChat;
  client.dispose();
});

test('a bounded native RAG job crosses the worker boundary once', async () => {
  const worker = new FakeWorker();
  const client = new GpuWorkerClient(worker);
  const counts: number[] = [];
  const pending = client.embedRagBatched(['first', 'second', 'third'], (count) => counts.push(count));
  worker.reply({ id: 'gpu-1', type: 'progress', progress: { status: 'rag:embedding', progress: 2 / 3 } });
  assert.deepEqual(counts, [2]);
  assert.deepEqual(worker.messages, [{ id: 'gpu-1', type: 'embed-rag-batched', texts: ['first', 'second', 'third'] }]);
  worker.reply({
    id: 'gpu-1',
    ok: true,
    result: [
      [1, 0],
      [2, 0],
      [3, 0],
    ],
  });
  assert.deepEqual(await pending, [
    [1, 0],
    [2, 0],
    [3, 0],
  ]);
  client.dispose();
});

test('native model reinstall requests stay separate for chat and RAG', async () => {
  const worker = new FakeWorker();
  const client = new GpuWorkerClient(worker);
  const rag = client.reinstallNativeRagModel();
  assert.deepEqual(worker.messages, [{ id: 'gpu-1', type: 'reinstall-rag-model' }]);
  worker.reply({ id: 'gpu-1', ok: true, result: null });
  await rag;
  const chat = client.reinstallNativeChatModel();
  assert.deepEqual(worker.messages.at(-1), { id: 'gpu-2', type: 'reinstall-chat-model', model: NATIVE_CHAT_MODEL.id });
  worker.reply({ id: 'gpu-2', ok: true, result: null });
  await chat;
  client.dispose();
});

test('streamed reply text reaches only its generation, and Stop sends an interrupt the worker can act on', async () => {
  const worker = new FakeWorker();
  const client = new GpuWorkerClient(worker);
  const controller = new AbortController();
  const streamed: string[] = [];
  const pending = client.generateChat(
    NATIVE_CHAT_MODEL.id,
    { messages: [{ role: 'user', content: 'hi' }] },
    {
      signal: controller.signal,
      onText: (text) => streamed.push(text),
    },
  );
  const generation = worker.messages[0]!;
  assert.equal(generation.type, 'generate-chat');
  worker.reply({ id: generation.id, type: 'text', text: 'Hel' });
  worker.reply({ id: 'gpu-999', type: 'text', text: 'not mine' });
  worker.reply({ id: generation.id, type: 'text', text: 'lo' });
  controller.abort();
  assert.deepEqual(worker.messages[1], { id: 'gpu-2', type: 'interrupt-chat', target: generation.id });
  worker.reply({ id: generation.id, ok: true, result: { text: 'Hello', toolCalls: [], interrupted: true } });
  assert.deepEqual(await pending, { text: 'Hello', toolCalls: [], interrupted: true });
  assert.deepEqual(streamed, ['Hel', 'lo']);
  controller.abort();
  assert.equal(worker.messages.length, 2, 'no interrupt once the generation has finished');
});

test('a truncated generation keeps its flag, and token counts are validated', async () => {
  const worker = new FakeWorker();
  const client = new GpuWorkerClient(worker);
  const generation = client.generateChat(NATIVE_CHAT_MODEL.id, { messages: [{ role: 'user', content: 'hi' }] });
  worker.reply({ id: 'gpu-1', ok: true, result: { text: 'Long answer', toolCalls: [], truncated: true } });
  assert.equal((await generation).truncated, true);
  const count = client.countChatTokens(NATIVE_CHAT_MODEL.id, { messages: [{ role: 'user', content: 'hi' }] });
  assert.equal(worker.messages[1]?.type, 'count-chat-tokens');
  worker.reply({ id: 'gpu-2', ok: true, result: 12 });
  assert.equal(await count, 12);
  const bad = client.countChatTokens(NATIVE_CHAT_MODEL.id, { messages: [{ role: 'user', content: 'hi' }] });
  worker.reply({ id: 'gpu-3', ok: true, result: -1 });
  await assert.rejects(bad, /invalid token count/);
});

test('the worker protocol accepts at most two well-formed images and nothing else', async () => {
  const { isGpuWorkerRequest } = await import('../src/engine/gpu/gpu-worker-protocol.ts');
  const base = {
    id: 'gpu-1',
    type: 'generate-chat',
    model: NATIVE_CHAT_MODEL.id,
    messages: [{ role: 'user', content: 'hi' }],
  };
  const image = { mediaType: 'image/png', data: 'iVBORw0KGgo=' };
  assert.equal(isGpuWorkerRequest({ ...base, images: [image] }), true);
  assert.equal(isGpuWorkerRequest({ ...base, images: [image, image, image] }), false);
  assert.equal(
    isGpuWorkerRequest({ ...base, images: [{ mediaType: 'image/svg+xml', data: 'PHN2Zz4=' }] }),
    false,
    'SVG is not an accepted image type',
  );
  assert.equal(isGpuWorkerRequest({ ...base, images: [{ mediaType: 'image/png', data: 'not base64!' }] }), false);
});

test('speech requests carry 16 kHz samples, and a transcript must be text', async () => {
  const worker = new FakeWorker();
  const client = new GpuWorkerClient(worker);
  const prepared = client.prepareSpeechModel(COHERE_SPEECH_MODEL.id);
  assert.deepEqual(worker.messages.at(-1), {
    id: 'gpu-1',
    type: 'prepare-speech-model',
    model: COHERE_SPEECH_MODEL.id,
  });
  worker.reply({ id: 'gpu-1', ok: true, result: null });
  await prepared;
  const samples = new Float32Array(16_000);
  const transcript = client.transcribeSpeech(PARAKEET_SPEECH_MODEL.id, samples);
  assert.equal((worker.messages.at(-1) as { samples?: unknown }).samples, samples);
  assert.equal((worker.messages.at(-1) as { model?: unknown }).model, PARAKEET_SPEECH_MODEL.id);
  worker.reply({ id: 'gpu-2', ok: true, result: 'Привіт' });
  assert.equal(await transcript, 'Привіт');
  const invalid = client.transcribeSpeech(PARAKEET_SPEECH_MODEL.id, samples);
  worker.reply({ id: 'gpu-3', ok: true, result: 42 });
  await assert.rejects(() => invalid, /invalid transcript/u);
  await assert.rejects(
    () => client.transcribeSpeech(PARAKEET_SPEECH_MODEL.id, new Float32Array(10)),
    /too short or too long/u,
  );
  const released = client.releaseSpeechModel();
  assert.deepEqual(worker.messages.at(-1), { id: 'gpu-4', type: 'release-speech-model' });
  assert.equal(client.isIdle, false);
  worker.reply({ id: 'gpu-4', ok: true, result: true });
  assert.equal(await released, true, 'the worker holds no model now');
  assert.equal(client.isIdle, true);
  const invalidRelease = client.releaseSpeechModel();
  worker.reply({ id: 'gpu-5', ok: true, result: null });
  await assert.rejects(() => invalidRelease, /invalid speech model release/u);
  client.dispose();
});

test('the worker accepts speech samples only as a bounded Float32Array', async () => {
  const { isGpuWorkerRequest } = await import('../src/engine/gpu/gpu-worker-protocol.ts');
  const model = PARAKEET_SPEECH_MODEL.id;
  const transcribe = { id: 'a', type: 'transcribe-speech', model };
  assert.equal(isGpuWorkerRequest({ ...transcribe, samples: new Float32Array(16_000) }), true);
  assert.equal(isGpuWorkerRequest({ ...transcribe, samples: new Float64Array(16_000) }), false);
  assert.equal(isGpuWorkerRequest({ ...transcribe, samples: [0, 0, 0] }), false);
  assert.equal(isGpuWorkerRequest({ ...transcribe, samples: new Float32Array(16_000 * 301) }), false);
  assert.equal(isGpuWorkerRequest({ ...transcribe, model: 'evil/model', samples: new Float32Array(16_000) }), false);
  assert.equal(isGpuWorkerRequest({ id: 'a', type: 'prepare-speech-model', model }), true);
  assert.equal(isGpuWorkerRequest({ id: 'a', type: 'prepare-speech-model', model: COHERE_SPEECH_MODEL.id }), true);
  assert.equal(isGpuWorkerRequest({ id: 'a', type: 'prepare-speech-model' }), false, 'a voice model must be named');
  assert.equal(isGpuWorkerRequest({ id: 'a', type: 'prepare-speech-model', model: 'evil/model' }), false);
  assert.equal(isGpuWorkerRequest({ id: 'a', type: 'release-speech-model' }), true);
});
