import assert from 'node:assert/strict';
import { test } from 'node:test';
import { StreamingSha256, verifyLocalModelArtifact } from '../src/engine/gpu/artifact-integrity.ts';

const encoder = new TextEncoder();
const ABC_SHA256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const BLOCK_BOUNDARY_SHA256 = '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1';

test('streaming SHA-256 produces the standard digest without buffering the complete value', () => {
  const digest = new StreamingSha256();
  digest.update(encoder.encode('a'));
  digest.update(encoder.encode('b'));
  digest.update(encoder.encode('c'));
  assert.equal(digest.digestHex(), ABC_SHA256);
  assert.throws(() => digest.update(encoder.encode('later')), /finalized/);
});

test('streaming SHA-256 remains correct across a SHA-256 block boundary', () => {
  const digest = new StreamingSha256();
  const input = encoder.encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq');
  for (let offset = 0; offset < input.byteLength; offset += 13) digest.update(input.subarray(offset, offset + 13));
  assert.equal(digest.digestHex(), BLOCK_BOUNDARY_SHA256);
});

test('approved artifacts are checked chunk by chunk before later onboarding can save them', async () => {
  async function* source(): AsyncGenerator<Uint8Array> {
    yield encoder.encode('a');
    yield encoder.encode('bc');
  }
  assert.deepEqual(
    await verifyLocalModelArtifact({ path: 'onnx/model.onnx', byteLength: 3, sha256: ABC_SHA256 }, source()),
    { path: 'onnx/model.onnx', byteLength: 3, sha256: ABC_SHA256 },
  );
});

test('artifact verification rejects an unapproved size or digest', async () => {
  await assert.rejects(
    () => verifyLocalModelArtifact({ path: 'model.onnx', byteLength: 2, sha256: ABC_SHA256 }, [encoder.encode('abc')]),
    /exceeds its approved byte length/,
  );
  await assert.rejects(
    () =>
      verifyLocalModelArtifact({ path: 'model.onnx', byteLength: 3, sha256: 'a'.repeat(64) }, [encoder.encode('abc')]),
    /SHA-256/,
  );
});
