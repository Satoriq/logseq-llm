import assert from 'node:assert/strict';
import { test } from 'node:test';
import { omitUndefined } from '../src/shared/objects.ts';

test('omitUndefined removes only undefined own values', () => {
  const source = { omitted: undefined, zero: 0, disabled: false, empty: '', nothing: null };

  assert.deepEqual(omitUndefined(source), { zero: 0, disabled: false, empty: '', nothing: null });
  assert.equal('omitted' in source, true);
});
