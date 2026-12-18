import { COHERE_SPEECH_MODEL } from '../src/engine/speech/cohere-speech-constants.ts';
import { PARAKEET_SPEECH_MODEL } from '../src/engine/speech/speech-constants.ts';
import { NATIVE_SPEECH_MODELS } from '../src/engine/speech/speech-models.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import {
  classifyModelRequest,
  verifyCachedModelFiles,
  verifyingModelFetch,
} from '../src/engine/gpu/native-model-fetch.ts';
import {
  NATIVE_MODEL_MANIFESTS,
  nativeModelDownloadBytes,
  nativeModelManifest,
} from '../src/engine/gpu/native-model-manifests.ts';
import { NATIVE_CHAT_MODELS, NATIVE_RAG_EMBEDDING_MODEL } from '../src/engine/gpu/native-huggingface-runtime.ts';

const body = new TextEncoder().encode('{"model_type":"qwen3"}');
const sha = createHash('sha256').update(body).digest('hex');
const manifest = {
  id: 'onnx-community/Test-ONNX',
  revision: 'abc1234',
  commit: 'abc1234def0000000000000000000000000000ab',
  files: [
    { path: 'config.json', size: body.byteLength, sha256: sha },
    { path: 'onnx/model_q4f16.onnx', size: 3, sha256: createHash('sha256').update('xyz').digest('hex') },
  ],
};
const base = 'https://huggingface.co/onnx-community/Test-ONNX/resolve';

test('only listed files of an approved model at its pinned revision are fetched', () => {
  assert.equal(classifyModelRequest(`${base}/abc1234/config.json`, [manifest]) !== 'not-listed', true);
  assert.equal(typeof classifyModelRequest(`${base}/${manifest.commit}/onnx/model_q4f16.onnx`, [manifest]), 'object');
  assert.equal(classifyModelRequest(`${base}/abc1234/special_tokens_map.json`, [manifest]), 'not-listed');
  assert.throws(() => classifyModelRequest(`${base}/0ther99/config.json`, [manifest]), /pinned revision/);
  // transformers.js probes `main` when it loses the revision: served from the pinned commit.
  const aliased = classifyModelRequest(`${base}/main/config.json`, [manifest]);
  assert.equal(aliased !== 'not-listed' && aliased.url, `${base}/${manifest.commit}/config.json`);
  assert.equal(classifyModelRequest(`${base}/main/special_tokens_map.json`, [manifest]), 'not-listed');
  assert.throws(
    () => classifyModelRequest(`${base}/abc1234/../../other/config.json`, [manifest]),
    /approved|malformed|pinned/,
  );
  assert.throws(
    () => classifyModelRequest('https://evil.example/onnx-community/Test-ONNX/resolve/abc1234/config.json', [manifest]),
    /non-Hugging-Face/,
  );
  assert.throws(
    () => classifyModelRequest('https://huggingface.co/someone/Other/resolve/abc1234/config.json', [manifest]),
    /approved local model catalog/,
  );
  assert.throws(() => classifyModelRequest('config.json', [manifest]), /relative/);
});

test('the verifying fetch passes matching bytes, fails tampered ones, and never requests unlisted files', async () => {
  const requested: string[] = [];
  const serve = (bytes: Uint8Array) =>
    verifyingModelFetch(
      async (url) => {
        requested.push(url);
        return new Response(bytes, { status: 200 });
      },
      { manifests: [manifest] },
    );
  const good = await serve(body)(`${base}/abc1234/config.json`);
  assert.deepEqual(new Uint8Array(await good.arrayBuffer()), body);

  const tampered = await serve(new TextEncoder().encode('{"model_type":"evil!"}'))(`${base}/abc1234/config.json`);
  await assert.rejects(tampered.arrayBuffer(), /pinned/);

  const truncated = await serve(body.slice(0, 5))(`${base}/abc1234/config.json`);
  await assert.rejects(truncated.arrayBuffer(), /bytes/);

  requested.length = 0;
  const viaMain = await serve(body)(`${base}/main/config.json`);
  assert.deepEqual(new Uint8Array(await viaMain.arrayBuffer()), body);
  assert.deepEqual(requested, [`${base}/${manifest.commit}/config.json`], 'a main request goes to the pinned commit');
  const tamperedMain = await serve(new TextEncoder().encode('{"model_type":"evil!"}'))(`${base}/main/config.json`);
  await assert.rejects(tamperedMain.arrayBuffer(), /pinned/);

  requested.length = 0;
  const missing = await serve(body)(`${base}/abc1234/tokenizer_config.json`);
  assert.equal(missing.status, 404);
  assert.deepEqual(requested, [], 'an unlisted file is answered locally, never requested');

  const notFound = await verifyingModelFetch(async () => new Response('gone', { status: 404 }), {
    manifests: [manifest],
  })(`${base}/abc1234/config.json`);
  assert.equal(notFound.status, 404);
});

function fakeCache(entries: Map<string, Uint8Array | string>) {
  const deleted: string[] = [];
  const put: string[] = [];
  return {
    deleted,
    put,
    cache: {
      keys: async () => [...entries.keys()].map((url) => new Request(url)),
      match: async (request: Request | string) => {
        const value = entries.get(typeof request === 'string' ? request : request.url);
        return value === undefined ? undefined : new Response(value);
      },
      delete: async (request: Request | string) => {
        const url = typeof request === 'string' ? request : request.url;
        deleted.push(url);
        return entries.delete(url);
      },
      put: async (url: string, response: Response) => {
        put.push(url);
        entries.set(url, await response.text());
      },
    },
  };
}

test('a main probe for a file cached at the pinned revision is answered offline, still checked', async () => {
  const requested: string[] = [];
  const offline = async (url: string) => {
    requested.push(url);
    throw new TypeError('Failed to fetch');
  };
  const cachedAt = (bytes: Uint8Array) => async (url: string) =>
    url === `${base}/abc1234/config.json` ? new Response(bytes, { status: 200 }) : undefined;
  const answer = await verifyingModelFetch(offline, { manifests: [manifest], cached: cachedAt(body) })(
    `${base}/main/config.json`,
  );
  assert.deepEqual(new Uint8Array(await answer.arrayBuffer()), body);
  assert.deepEqual(requested, [], 'no network request');
  const tampered = await verifyingModelFetch(offline, {
    manifests: [manifest],
    cached: cachedAt(new TextEncoder().encode('{"model_type":"evil!"}')),
  })(`${base}/main/config.json`);
  await assert.rejects(tampered.arrayBuffer(), /pinned/);
  await assert.rejects(
    verifyingModelFetch(offline, { manifests: [manifest], cached: async () => undefined })(`${base}/main/config.json`),
    /Failed to fetch/,
    'not cached: the network is tried',
  );
});

test('a connection that never answers fails after the header timeout instead of hanging', async () => {
  let aborted = false;
  const silent = (_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        aborted = true;
        reject(new DOMException('aborted', 'AbortError'));
      });
    });
  await assert.rejects(
    verifyingModelFetch(silent, { manifests: [manifest], headersTimeoutMs: 20 })(`${base}/abc1234/config.json`),
    /did not answer within/,
  );
  assert.equal(aborted, true, 'the request is cancelled');
  const slowBody = await verifyingModelFetch(async () => new Response(body, { status: 200 }), {
    manifests: [manifest],
    headersTimeoutMs: 20,
  })(`${base}/abc1234/config.json`);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(
    new Uint8Array(await slowBody.arrayBuffer()),
    body,
    'a body that started is not cut off by the timeout',
  );
});

test('files cached before verification are hashed once; a mismatch is evicted for a fresh download', async () => {
  const goodUrl = `${base}/abc1234/config.json`;
  const badUrl = `${base}/abc1234/onnx/model_q4f16.onnx`;
  const assets = fakeCache(
    new Map<string, Uint8Array | string>([
      [goodUrl, body],
      [badUrl, 'abc'],
      ['https://huggingface.co/other/x/resolve/main/y', 'ignored'],
    ]),
  );
  const markers = fakeCache(new Map());
  const checked: string[] = [];
  const first = await verifyCachedModelFiles(manifest, { assets: assets.cache, verified: markers.cache }, (file) =>
    checked.push(file.path),
  );
  assert.deepEqual(first, { verified: 1, removed: 1 });
  assert.deepEqual(assets.deleted, [badUrl]);
  assert.deepEqual(markers.put, [goodUrl]);
  checked.length = 0;
  const second = await verifyCachedModelFiles(manifest, { assets: assets.cache, verified: markers.cache }, (file) =>
    checked.push(file.path),
  );
  assert.deepEqual(second, { verified: 0, removed: 0 });
  assert.deepEqual(checked, [], 'a remembered file is not hashed again');
});

test('a file cached under main before the fence existed is checked like a pinned one', async () => {
  const stale = `${base}/main/config.json`;
  const assets = fakeCache(new Map<string, Uint8Array | string>([[stale, '{"model_type":"newer upstream"}']]));
  assert.deepEqual(await verifyCachedModelFiles(manifest, { assets: assets.cache, verified: null }), {
    verified: 0,
    removed: 1,
  });
  assert.deepEqual(assets.deleted, [stale], 'a main entry that differs from the pinned file is evicted');
  const matching = fakeCache(new Map<string, Uint8Array | string>([[stale, body]]));
  assert.deepEqual(await verifyCachedModelFiles(manifest, { assets: matching.cache, verified: null }), {
    verified: 1,
    removed: 0,
  });
});

test('every catalog model has a manifest at exactly its pinned revision, with full SHA-256 values', () => {
  for (const model of [NATIVE_RAG_EMBEDDING_MODEL, ...NATIVE_CHAT_MODELS]) {
    const pinned = nativeModelManifest(model.id);
    assert.ok(pinned, `${model.id} has a manifest`);
    assert.equal(pinned.revision, model.revision);
    assert.match(pinned.commit, /^[0-9a-f]{40}$/u);
    assert.ok(pinned.commit.startsWith(model.revision), 'the full commit extends the pinned revision');
    assert.ok(
      pinned.files.some((file) => file.path.startsWith('onnx/')),
      'weights are listed',
    );
    for (const file of pinned.files) assert.match(file.sha256, /^[0-9a-f]{64}$/u);
    assert.ok(nativeModelDownloadBytes(model.id) > 100_000_000);
  }
  assert.equal(NATIVE_MODEL_MANIFESTS.length, NATIVE_CHAT_MODELS.length + 1 + NATIVE_SPEECH_MODELS.length);
});

test('Parakeet Ultra is pinned to its full commit, every file is required, and the runtime names match', () => {
  const pinned = nativeModelManifest(PARAKEET_SPEECH_MODEL.id);
  assert.ok(pinned);
  assert.equal(pinned.everyFileRequired, true);
  assert.equal(pinned.revision, PARAKEET_SPEECH_MODEL.revision);
  assert.equal(pinned.commit, PARAKEET_SPEECH_MODEL.commit);
  assert.ok(pinned.commit.startsWith(pinned.revision));
  const paths = pinned.files.map((file) => file.path).sort();
  assert.deepEqual(
    paths,
    [
      PARAKEET_SPEECH_MODEL.decoderPath,
      PARAKEET_SPEECH_MODEL.encoderPath,
      PARAKEET_SPEECH_MODEL.encoderDataPath,
      PARAKEET_SPEECH_MODEL.vocabularyPath,
    ].sort(),
  );
  assert.ok(PARAKEET_SPEECH_MODEL.encoderDataPath.endsWith(`/${PARAKEET_SPEECH_MODEL.encoderDataName}`));
  for (const file of pinned.files) assert.match(file.sha256, /^[0-9a-f]{64}$/u);
});

test('Cohere Transcribe 2 Nano is pinned to its full commit with the q4f16 weights transformers.js loads', () => {
  const pinned = nativeModelManifest(COHERE_SPEECH_MODEL.id);
  assert.ok(pinned);
  assert.equal(pinned.everyFileRequired, true);
  assert.equal(pinned.revision, COHERE_SPEECH_MODEL.revision);
  assert.equal(pinned.commit, COHERE_SPEECH_MODEL.commit);
  assert.ok(pinned.commit.startsWith(pinned.revision));
  const paths = pinned.files.map((file) => file.path);
  const weights = ['encoder_model', 'decoder_model_merged'].flatMap((part) =>
    ['.onnx', '.onnx_data'].map((suffix) => `onnx/${part}_${COHERE_SPEECH_MODEL.dtype}${suffix}`),
  );
  const configs = ['config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json'];
  for (const path of [...weights, ...configs]) {
    assert.ok(paths.includes(path), path);
  }
  for (const file of pinned.files) assert.match(file.sha256, /^[0-9a-f]{64}$/u);
});
