import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ToolInputError } from '../src/engine/tool-runner/index.ts';
import {
  formatTag,
  mentionsTag,
  normalizeOutline,
  quoteText,
  tagsEdn,
  tagsIn,
} from '../../core/src/tools/graph-write-text.ts';

test('plugin engine shares the proposed-write text grammar without a graph writer', () => {
  assert.deepEqual(normalizeOutline('one\n\ntwo'), { markdown: '- one\n- two', blocks: 2 });
  assert.deepEqual(normalizeOutline('- parent\n\t- child'), { markdown: '- parent\n  - child', blocks: 2 });
  assert.equal(tagsEdn(['ai', 'needs "review"']), '["ai" "needs \\"review\\""]');
  assert.deepEqual(tagsIn('plain #one #[[two words]] and #three,'), ['one', 'two words', 'three']);
  assert.equal(formatTag('one'), '#one');
  assert.equal(formatTag('two words'), '#[[two words]]');
  assert.equal(mentionsTag('keep #[[Private Notes]]', 'private notes'), true);
  assert.equal(mentionsTag('ordinary private prose', 'private'), false);
  assert.equal(quoteText('  a\nlong  line  ', 10), '"a long lin…"');
});

test('shared proposed-write text grammar keeps malformed outlines fail-closed', () => {
  assert.throws(() => normalizeOutline('   '), ToolInputError);
  assert.throws(() => normalizeOutline('  - child first\n- parent'), ToolInputError);
});
