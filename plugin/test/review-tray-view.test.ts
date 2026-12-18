import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PendingApproval } from '../src/chat/approval-cards/types.ts';
import {
  dockHeading,
  isRiskyReview,
  reviewStateLabel,
  waitingReviews,
} from '../src/chat/review-tray/review-tray-view.ts';
import { REVIEW_TRAY_TEXT } from '../src/chat/review-tray/review-tray-constants.ts';

const STATE = REVIEW_TRAY_TEXT.state;
const card = (id: string, extra: Partial<PendingApproval> = {}): PendingApproval => ({
  id,
  title: id,
  target: 'Journal',
  tool: 'update_block',
  warnings: [],
  reviewable: true,
  kind: 'change',
  state: 'waiting',
  ...extra,
});

test('only reviewable cards still waiting for you are listed', () => {
  const cards = [card('a'), card('b', { state: 'applying' }), card('c', { reviewable: false })];
  assert.deepEqual(
    waitingReviews(cards).map(({ id }) => id),
    ['a'],
  );
});

test('each row says what kind of decision waits', () => {
  assert.equal(reviewStateLabel({ kind: 'change', state: 'waiting' }), STATE.review);
  assert.equal(reviewStateLabel({ kind: 'consult', state: 'waiting' }), STATE.question);
  assert.equal(reviewStateLabel({ kind: 'banned', state: 'waiting' }), STATE.banned);
  assert.equal(reviewStateLabel({ kind: 'banned', state: 'applying' }), STATE.sending);
  assert.equal(reviewStateLabel({ kind: 'change', state: 'applying' }), STATE.applying);
});

test('a warning or a tool that takes something away marks the row as risky', () => {
  assert.equal(isRiskyReview({ warnings: [], tool: 'update_block' }), false);
  assert.equal(isRiskyReview({ warnings: [], tool: 'delete_blocks' }), true);
  assert.equal(isRiskyReview({ warnings: ['Large change'], tool: 'add_blocks' }), true);
});

test('the dock counts banned-word items apart from changes', () => {
  assert.equal(dockHeading([card('a')]), '1 change needs review');
  assert.equal(dockHeading([card('a'), card('b', { kind: 'banned' })]), '2 changes need review');
  assert.equal(dockHeading([card('a', { kind: 'banned' })]), '1 item needs review');
  assert.equal(dockHeading([card('a', { kind: 'banned' }), card('b', { kind: 'banned' })]), '2 items need review');
});
