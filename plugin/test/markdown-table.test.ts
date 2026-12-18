import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tableAt, tableCells } from '../src/shared/markdown-renderer/markdown-table.ts';

test('table cells keep escaped pipes and pipes inside inline code', () => {
  assert.deepEqual(tableCells('| a \\| b | `x|y` | 3 |'), ['a | b', '`x|y`', '3']);
  assert.deepEqual(tableCells('no pipes here'), null);
});

test('a table needs a separator line, and rows are cut or padded to the heading count', () => {
  const lines = ['| L | C | R | P |', '| :--- | :---: | ---: | --- |', '| 1 | 2 |', '| 1 | 2 | 3 | 4 | 5 |', 'after'];
  assert.deepEqual(tableAt(lines, 0), {
    headings: ['L', 'C', 'R', 'P'],
    alignments: ['left', 'center', 'right', null],
    rows: [
      ['1', '2', '', ''],
      ['1', '2', '3', '4'],
    ],
    end: 4,
  });
  assert.equal(tableAt(['a | b', 'just prose | with a pipe'], 0), null);
});
