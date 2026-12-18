import assert from 'node:assert/strict';
import { test } from 'node:test';
import { relatedHits } from '../src/engine/native-rag/hit-ranking.ts';
import { RAG_MIN_SCORE } from '../src/engine/native-rag/native-rag-constants.ts';

const hits = [
  { uuid: 'close', ordinal: 0, score: 0.6 },
  { uuid: 'loose', ordinal: 2, score: 0.4 },
  { uuid: 'unrelated', ordinal: 1, score: 0.2 },
];

test('automatic notes need a clear match; a requested search also gets loose ones', () => {
  assert.deepEqual(
    relatedHits(hits, [], RAG_MIN_SCORE.automatic).map((hit) => hit.uuid),
    ['close'],
  );
  assert.deepEqual(
    relatedHits(hits, [], RAG_MIN_SCORE.requested).map((hit) => hit.uuid),
    ['close', 'loose'],
  );
});

test('an exact-word match counts only when its block is related by meaning', () => {
  const found = relatedHits(hits, ['unrelated', 'missing', 'loose'], RAG_MIN_SCORE.requested);
  assert.deepEqual(
    found.map((hit) => hit.uuid),
    ['loose', 'close'],
    'the exact match ranks first, and blocks without a related score stay out',
  );
  assert.equal(found[0]?.ordinal, 2, 'the exact match keeps its best fragment');
});

test('nothing related means no notes at all', () => {
  assert.deepEqual(relatedHits(hits, ['unrelated'], 0.9), []);
});
