import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TOOL_ERROR } from '../src/tools/tool-errors.ts';

test('the shared approval boundary keeps its established user-facing message', () => {
  assert.equal(TOOL_ERROR.writesNeedPanel, 'Writes need the Logseq AI panel, where you approve them.');
  assert.equal(TOOL_ERROR.blockUuid, '"uuid" must be a block uuid');
});
