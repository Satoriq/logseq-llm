import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NotePassages } from '../src/providers/note-passages.ts';

test('only full repeated bodies collapse across sources, preserving labels and tool IDs', () => {
  const body = 'The complete original body of this note is long enough to matter when it is repeated.';
  const passages = new NotePassages();
  const page = 'Page "A"\n- ' + body;
  assert.equal(passages.compact(page, 'attachment 1'), page);
  const rag = passages.compact('[1] Important\nBlock: ' + body + '\n- Another child', 'source 1');
  assert.match(rag, /Important\nBlock: \[Same text as attachment 1 line 2/);
  assert.match(rag, /Another child/);
  assert.ok(!rag.includes(body));
  const tool = passages.compact('- ' + body + '  [id:abcd]', '', false);
  assert.match(tool, /Same text.*  \[id:abcd\]/);
  assert.equal(passages.compact('- ' + body + ' changed', '', false), '- ' + body + ' changed');
  assert.equal(new NotePassages().compact(page, 'other'), page);
});
