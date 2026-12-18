import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plural, quoteText, truncate } from '../src/shared/text-format.ts';

const LONG_TEXT = 'one two three';
const SINGULAR = 'change';
const IRREGULAR_PLURAL = 'people';

test('truncate retains short text and adds one ellipsis only after the requested prefix', () => {
  assert.equal(truncate(LONG_TEXT, LONG_TEXT.length), LONG_TEXT);
  assert.equal(truncate(LONG_TEXT, 7), 'one two…');
});

test('quoteText compacts whitespace before applying the existing truncation rule', () => {
  assert.equal(quoteText('  one\n two  three ', 7), '"one two…"');
});

test('plural selects the singular at one and supports an explicit irregular plural', () => {
  assert.equal(plural(1, SINGULAR), SINGULAR);
  assert.equal(plural(2, SINGULAR), 'changes');
  assert.equal(plural(2, 'person', IRREGULAR_PLURAL), IRREGULAR_PLURAL);
});
