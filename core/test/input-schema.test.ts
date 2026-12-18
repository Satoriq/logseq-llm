import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blockUuid, limitProperty, requiredInput } from '../src/tools/input-schema.ts';

test('input-schema helpers preserve the established UUID and positive-limit shapes', () => {
  assert.deepEqual(blockUuid('Block uuid from a read result'), {
    type: 'string',
    description: 'Block uuid from a read result',
  });
  assert.deepEqual(limitProperty(50), { type: 'integer', minimum: 1, maximum: 50 });
  assert.deepEqual(limitProperty(50, 'Max results (default 20)'), {
    type: 'integer',
    minimum: 1,
    maximum: 50,
    description: 'Max results (default 20)',
  });
});

test('closed inputs require exactly the supplied properties', () => {
  const properties = { title: { type: 'string' }, limit: limitProperty(10) };
  assert.deepEqual(requiredInput(properties), {
    type: 'object',
    properties,
    required: ['title', 'limit'],
    additionalProperties: false,
  });
});
