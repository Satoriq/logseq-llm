import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainOutput } from '../src/tools/plain-output.ts';

test('plain tool outputs keep independent audit lists', () => {
  const first = plainOutput('ok');
  assert.deepEqual(first, { text: 'ok', sentUuids: [], hiddenCount: 0 });
  assert.notEqual(first.sentUuids, plainOutput('ok').sentUuids);
});
