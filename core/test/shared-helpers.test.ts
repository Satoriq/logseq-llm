import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareByOrder } from '../src/graph/block-order.ts';
import { omitKeys } from '../src/shared/objects.ts';
import { displayText } from '../src/shared/text-format.ts';
import { CONTROL_CHARACTER, UNSAFE_CONTROL_CHARACTERS } from '../src/shared/text-patterns.ts';
import { parseCheckboxPropertyValue, parseNumberPropertyValue } from '../src/tools/write-rules/index.ts';

const LAST_CODE_UNIT = 0xffff;
const LAST_CONTROL = 0x1f;
const DELETE = 0x7f;
const PROSE_CONTROLS = new Set(['\t', '\n', '\r']);

test('control characters are C0 and DEL; prose keeps its tab and line breaks', () => {
  for (let code = 0; code <= LAST_CODE_UNIT; code += 1) {
    const character = String.fromCharCode(code);
    const isControl = code <= LAST_CONTROL || code === DELETE;
    const isUnsafe = isControl && !PROSE_CONTROLS.has(character);
    assert.equal(CONTROL_CHARACTER.test(character), isControl, `U+${code.toString(16)}`);
    assert.equal(character.replace(UNSAFE_CONTROL_CHARACTERS, ''), isUnsafe ? '' : character, `U+${code.toString(16)}`);
  }
});

test('blocks sort by order key, then id', () => {
  const blocks = [
    { order: 'a1', id: 3 },
    { order: 'Zz', id: 4 },
    { order: 'a1', id: 1 },
  ];
  assert.deepEqual(
    blocks.sort(compareByOrder).map((block) => block.id),
    [4, 1, 3],
  );
});

test('property values: numbers and checkboxes accept their text and nothing else', () => {
  assert.equal(parseNumberPropertyValue(' 2.5 '), 2.5);
  assert.equal(parseNumberPropertyValue(0), 0);
  for (const value of ['', ' ', 'x', 'Infinity', Number.NaN, null, true, [1]]) {
    assert.equal(parseNumberPropertyValue(value), null);
  }

  assert.equal(parseCheckboxPropertyValue('true'), true);
  assert.equal(parseCheckboxPropertyValue(false), false);
  for (const value of ['yes', 1, null, undefined]) assert.equal(parseCheckboxPropertyValue(value), null);
});

test('labels never show an object, and omitted keys leave the original alone', () => {
  assert.equal(displayText({ title: 'x' }), '');
  assert.equal(displayText(undefined), '');
  assert.equal(displayText(5), '5');

  const original = { keep: 1, drop: 2 };
  assert.deepEqual(omitKeys(original, ['drop']), { keep: 1 });
  assert.deepEqual(original, { keep: 1, drop: 2 });
});
