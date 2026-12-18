import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ContentReview } from '../src/engine/content-review/index.ts';

test('shared content review needs only browser-safe digest and approval ports', async () => {
  const cards: string[] = [];
  const review = new ContentReview({
    words: async () => ['bank'],
    digest: { sha256: async () => 'a'.repeat(64) },
    request: async (chatId, turnId, request) => {
      cards.push(request.tool);
      return {
        view: { ...request, id: 'review-1', chatId, turnId, createdAt: 1 },
        decision: { decision: 'apply', reason: 'user', accepted: ['0'] },
      };
    },
  });

  const result = await review.reviewText('- my bank is local', {
    chatId: 'chat-1',
    turnId: 'turn-1',
    what: 'a fake read result',
  });
  assert.equal(result.text, '- my bank is local');
  assert.deepEqual(cards, ['banned_words']);
});
