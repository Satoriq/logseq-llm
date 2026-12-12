import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatGpuProbe, isGpuProbe, probeWebGpu } from '../src/engine/gpu/gpu-probe.ts';
import { validateLocalModelArtifact, validateLocalModelManifest } from '../src/engine/gpu/model-manifest.ts';

test('GPU probe stays informative when WebGPU is absent', async () => {
  const probe = await probeWebGpu({});
  assert.equal(probe.status, 'unavailable');
  assert.match(probe.detail, /not exposed/);
  assert.equal(probe.missingFeatures.length, 4);
});

test('GPU probe reports a usable adapter and missing optional features', async () => {
  const probe = await probeWebGpu({
    gpu: {
      requestAdapter: async () => ({
        features: new Set(['shader-f16', 'subgroups']),
        limits: { maxBufferSize: 4_294_967_296, ignored: 'not-a-number' },
      }),
    },
  });
  assert.equal(probe.status, 'available');
  assert.deepEqual(probe.features, ['shader-f16', 'subgroups']);
  assert.deepEqual(probe.missingFeatures, ['timestamp-query', 'packed_4x8_integer_dot_product']);
  assert.equal(probe.limits.maxBufferSize, 4_294_967_296);
  assert.match(formatGpuProbe(probe), /available/);
  assert.equal(isGpuProbe(probe), true);
  assert.equal(isGpuProbe({ ...probe, missingFeatures: ['unknown'] }), false);
});

test('a future model manifest requires immutable, individually pinned local artifacts', () => {
  assert.deepEqual(
    validateLocalModelManifest({
      id: 'onnx-community/Qwen3-Embedding-0.6B-ONNX',
      kind: 'embedding',
      revision: 'c25a394',
      localPath: 'models/qwen3-embedding-0.6b',
      artifacts: [{ path: 'config.json', byteLength: 104, sha256: 'a'.repeat(64) }],
    }),
    {
      id: 'onnx-community/Qwen3-Embedding-0.6B-ONNX',
      kind: 'embedding',
      revision: 'c25a394',
      localPath: 'models/qwen3-embedding-0.6b',
      artifacts: [{ path: 'config.json', byteLength: 104, sha256: 'a'.repeat(64) }],
    },
  );
  assert.throws(
    () =>
      validateLocalModelManifest({
        id: 'example',
        kind: 'chat',
        revision: 'main',
        localPath: 'https://example.invalid/model',
        artifacts: [{ path: 'model.onnx', byteLength: 1, sha256: 'a'.repeat(64) }],
      }),
    /revision/,
  );
  assert.throws(
    () =>
      validateLocalModelManifest({
        id: 'example/model',
        kind: 'embedding',
        revision: 'abcdef0',
        localPath: '../outside-plugin',
        artifacts: [{ path: 'model.onnx', byteLength: 1, sha256: 'a'.repeat(64) }],
      }),
    /plugin model root/,
  );
  assert.throws(
    () => validateLocalModelArtifact({ path: '../outside.onnx', byteLength: 1, sha256: 'a'.repeat(64) }),
    /plugin model root/,
  );
  assert.throws(
    () =>
      validateLocalModelManifest({
        id: 'example/model',
        kind: 'embedding',
        revision: 'abcdef0',
        localPath: 'models/example',
        artifacts: [
          { path: 'model.onnx', byteLength: 1, sha256: 'a'.repeat(64) },
          { path: 'model.onnx', byteLength: 1, sha256: 'b'.repeat(64) },
        ],
      }),
    /unique/,
  );
});
