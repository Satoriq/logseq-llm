import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  installModel,
  isInstalled,
  modelCacheUrl,
  modelInstallState,
  removeModel,
} from '../src/engine/gpu/model-install.ts';
import { ModelInstaller } from '../src/engine/gpu/model-install-client.ts';
import type { ModelInstallRequest } from '../src/engine/gpu/model-install.ts';
import type { NativeModelManifest } from '../src/engine/gpu/native-model-manifests.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const FILES = { 'config.json': '{"a":1}', 'onnx/model.onnx': 'weights-weights-weights' };
const MANIFEST: NativeModelManifest = {
  id: 'org/Tiny-ONNX',
  revision: 'abc1234',
  commit: 'abc1234def5678abc1234def5678abc1234def56',
  files: Object.entries(FILES).map(([path, text]) => ({ path, size: bytes(text).byteLength, sha256: sha(text) })),
};

class FakeCache {
  entries = new Map<string, string>();
  async keys() {
    return [...this.entries.keys()].map((url) => ({ url }) as Request);
  }
  async match(request: Request | string) {
    const text = this.entries.get(typeof request === 'string' ? request : request.url);
    return text === undefined ? undefined : new Response(text);
  }
  async put(url: string, response: Response) {
    this.entries.set(url, await response.text());
  }
  async delete(request: Request | string) {
    return this.entries.delete(typeof request === 'string' ? request : request.url);
  }
}

function server(body: (path: string) => string = (path) => FILES[path as keyof typeof FILES]) {
  const asked: string[] = [];
  const fetcher = async (url: string) => {
    asked.push(url);
    const path = url.split(`/resolve/${MANIFEST.commit}/`)[1] ?? '';
    return new Response(body(path), { status: 200 });
  };
  return { fetcher, asked };
}

test('install downloads only missing files from the pinned commit, under the key transformers.js looks up', async () => {
  const cache = new FakeCache();
  const verified = new FakeCache();
  assert.equal(isInstalled(await modelInstallState(MANIFEST, cache)), false);
  cache.entries.set(modelCacheUrl(MANIFEST, MANIFEST.files[0]!), FILES['config.json']);
  const { fetcher, asked } = server();
  const progress: number[] = [];
  await installModel(MANIFEST, { cache, verified, fetcher, onProgress: (step) => progress.push(step.bytes) });
  assert.deepEqual(asked, [`https://huggingface.co/org/Tiny-ONNX/resolve/${MANIFEST.commit}/onnx/model.onnx`]);
  assert.equal(
    cache.entries.get('https://huggingface.co/org/Tiny-ONNX/resolve/abc1234/onnx/model.onnx'),
    FILES['onnx/model.onnx'],
  );
  assert.equal(
    verified.entries.get('https://huggingface.co/org/Tiny-ONNX/resolve/abc1234/onnx/model.onnx'),
    MANIFEST.files[1]!.sha256,
  );
  assert.equal(progress.at(-1), MANIFEST.files[0]!.size + MANIFEST.files[1]!.size);
  const state = await modelInstallState(MANIFEST, cache);
  assert.equal(isInstalled(state), true);
  assert.equal(state.bytes, state.totalBytes);
});

test('a model without its optional template or processor files still counts as installed', async () => {
  const manifest: NativeModelManifest = {
    ...MANIFEST,
    files: [...MANIFEST.files, { path: 'chat_template.jinja', size: 3, sha256: sha('{{}}') }],
  };
  const cache = new FakeCache();
  for (const file of MANIFEST.files) cache.entries.set(modelCacheUrl(manifest, file), 'x');
  const state = await modelInstallState(manifest, cache);
  assert.equal(isInstalled(state), true);
  assert.equal(state.files, 2);
  cache.entries.delete(modelCacheUrl(manifest, MANIFEST.files[1]!));
  assert.equal(isInstalled(await modelInstallState(manifest, cache)), false, 'weights are required');
});

test('a voice model needs every listed file, vocabulary included', async () => {
  const manifest: NativeModelManifest = {
    ...MANIFEST,
    everyFileRequired: true,
    files: [...MANIFEST.files, { path: 'vocab.txt', size: 3, sha256: sha('a 0') }],
  };
  const cache = new FakeCache();
  for (const file of MANIFEST.files) cache.entries.set(modelCacheUrl(manifest, file), 'x');
  assert.equal(isInstalled(await modelInstallState(manifest, cache)), false);
  cache.entries.set(modelCacheUrl(manifest, manifest.files[2]!), 'a 0');
  assert.equal(isInstalled(await modelInstallState(manifest, cache)), true);
});

test('a tampered or truncated file is never stored, and the install fails', async () => {
  for (const bad of ['weights-weights-WEIGHTS', 'weights']) {
    const cache = new FakeCache();
    const { fetcher } = server((path) => (path === 'onnx/model.onnx' ? bad : FILES['config.json']));
    await assert.rejects(installModel(MANIFEST, { cache, fetcher }), /SHA-256|bytes/);
    assert.equal(cache.entries.has(modelCacheUrl(MANIFEST, MANIFEST.files[1]!)), false, bad);
  }
});

test('cancel stops the download; remove deletes every revision of the model and its verification records', async () => {
  const cache = new FakeCache();
  const controller = new AbortController();
  controller.abort(new Error('Download cancelled.'));
  await assert.rejects(
    installModel(MANIFEST, { cache, fetcher: server().fetcher, signal: controller.signal }),
    /cancelled/,
  );
  assert.equal(cache.entries.size, 0);

  const verified = new FakeCache();
  cache.entries.set('https://huggingface.co/org/Tiny-ONNX/resolve/abc1234/config.json', '{}');
  cache.entries.set('https://huggingface.co/org/Tiny-ONNX/resolve/main/config.json', '{}');
  cache.entries.set('https://huggingface.co/org/Other-ONNX/resolve/abc1234/config.json', '{}');
  verified.entries.set('https://huggingface.co/org/Tiny-ONNX/resolve/abc1234/config.json', 'x');
  assert.equal(await removeModel(MANIFEST, cache, verified), 2);
  assert.deepEqual([...cache.entries.keys()], ['https://huggingface.co/org/Other-ONNX/resolve/abc1234/config.json']);
  assert.equal(verified.entries.size, 0);
});

test('the installer client relays progress, results and cancellation to its worker', async () => {
  const posted: ModelInstallRequest[] = [];
  let listener: (event: { data: unknown }) => void = () => undefined;
  const installer = new ModelInstaller(() => ({
    addEventListener: (type: string, handler: (event: never) => void) => {
      if (type === 'message') listener = handler as typeof listener;
    },
    postMessage: (message: ModelInstallRequest) => void posted.push(message),
    terminate: () => undefined,
  }));
  const seen: number[] = [];
  const controller = new AbortController();
  const done = installer.install('org/Tiny-ONNX', (progress) => seen.push(progress.bytes), controller.signal);
  const id = posted[0]!.id;
  listener({ data: { id, type: 'progress', progress: { bytes: 5, totalBytes: 10, file: 'x' } } });
  listener({ data: { id, type: 'done' } });
  await done;
  assert.deepEqual(seen, [5]);
  const failing = installer.install('org/Tiny-ONNX');
  listener({ data: { id: posted.at(-1)!.id, type: 'error', message: 'offline' } });
  await assert.rejects(failing, /offline/);
  const stop = new AbortController();
  const cancelled = installer.install('org/Tiny-ONNX', undefined, stop.signal);
  stop.abort();
  assert.deepEqual(posted.at(-1), { id: posted.at(-1)!.id, type: 'cancel', target: posted.at(-2)!.id });
  listener({ data: { id: posted.at(-2)!.id, type: 'error', message: 'Download cancelled.' } });
  await assert.rejects(cancelled, /cancelled/);
});
