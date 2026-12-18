import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ModelStatusBoard } from '../src/app/browser-local/model-status.ts';
import { NoteIndexProgress } from '../src/app/browser-local/note-index-progress.ts';

test('large pages show the newest batch count and saving cancels pending updates', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 });
  const board = new ModelStatusBoard();
  const progress = new NoteIndexProgress(board);
  const page = { phase: 'indexing' as const, scanned: 2, pages: 1, totalPages: 1502, chunks: 99, reused: 3 };
  for (const embedded of [0, 2, 4]) progress.report({ ...page, embedded });
  t.mock.timers.tick(1000);
  assert.match(board.current.rag.detail, /2\/1502 · 1 indexed · 4\/96 chunks embedded · 3 unchanged/);
  progress.report({ ...page, embedded: 6 });
  progress.report({ phase: 'saving', pages: 1502, totalPages: 1502 });
  t.mock.timers.tick(1000);
  assert.match(board.current.rag.detail, /Saving/);
  assert.match(progress.summary(), /99 note chunks/);
});
