import assert from 'node:assert/strict';
import { test } from 'node:test';
import { errorMessage } from '../src/shared/errors.ts';
import { isRecord, isStringArray, isUuid } from '../src/shared/guards.ts';

const UUID = 'a558ac4e-ae05-43f3-af22-f167c5f56975';
const INVALID_UUID = 'not-a-uuid';
const FALLBACK = 'unknown error';

test('record guard accepts only non-array objects', () => {
  assert.equal(isRecord({}), true);
  assert.equal(isRecord(Object.create(null)), true);
  assert.equal(isRecord([]), false);
  assert.equal(isRecord(null), false);
  assert.equal(isRecord(FALLBACK), false);
});

test('UUID guard preserves the canonical handle boundary', () => {
  assert.equal(isUuid(UUID), true);
  assert.equal(isUuid(UUID.toUpperCase()), true);
  assert.equal(isUuid(INVALID_UUID), false);
  assert.equal(isUuid(`${UUID}x`), false);
});

test('errorMessage returns trimmed Error detail or the supplied fallback', () => {
  assert.equal(errorMessage(new Error('  device lost  '), FALLBACK), 'device lost');
  assert.equal(errorMessage(new Error(''), FALLBACK), FALLBACK);
  assert.equal(errorMessage(FALLBACK, FALLBACK), FALLBACK);
});

test('string arrays accept empty lists and reject mixed values', () => {
  assert.equal(isStringArray([]), true);
  assert.equal(isStringArray(['a', 'b']), true);
  assert.equal(isStringArray(['a', 1]), false);
  assert.equal(isStringArray('a'), false);
});
