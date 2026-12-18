import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodeFloat16Base64,
  dotFloat16,
  encodeFloat16Base64,
  float16Bits,
  float16Value,
  toFloat16,
} from '../src/engine/native-rag/vector-codec.ts';

test('float16 round trips exact values and rounds others to the nearest representable number', () => {
  for (const value of [0, 1, -1, 0.5, -2, 65504, 2 ** -14, 2 ** -24]) {
    assert.equal(float16Value(float16Bits(value)), value);
  }
  assert.equal(float16Value(float16Bits(1e6)), Infinity, 'overflow saturates');
  assert.equal(float16Value(float16Bits(1e-9)), 0, 'underflow flushes to zero');
  for (const value of [0.0312, -0.0478, 0.1234567, 0.000731]) {
    const decoded = float16Value(float16Bits(value));
    assert.ok(Math.abs(decoded - value) <= Math.abs(value) * 2 ** -10, `${value} -> ${decoded}`);
  }
});

test('stored vectors survive base64 and reject the wrong size or non-finite values', () => {
  const vector = toFloat16([0.1, -0.2, 0.3, 0.0005]);
  const encoded = encodeFloat16Base64(vector);
  assert.deepEqual(decodeFloat16Base64(encoded, 4), vector);
  assert.equal(decodeFloat16Base64(encoded, 3), null);
  assert.equal(decodeFloat16Base64('not base64 !!', 4), null);
  assert.equal(decodeFloat16Base64(encodeFloat16Base64(new Uint16Array([0x7c00, 0, 0, 0])), 4), null);
});

test('float16 scoring keeps the ranking of normalized embeddings', () => {
  const query = new Float32Array([0.6, 0.8, 0, 0]);
  const close = toFloat16([0.62, 0.78, 0.05, 0]);
  const far = toFloat16([0, 0.1, 0.99, 0.05]);
  assert.ok(dotFloat16(close, query) > dotFloat16(far, query));
  assert.ok(Math.abs(dotFloat16(close, query) - (0.62 * 0.6 + 0.78 * 0.8)) < 1e-3);
  assert.equal(dotFloat16(toFloat16([1, 0]), query), Number.NEGATIVE_INFINITY, 'mismatched dimensions never score');
});
