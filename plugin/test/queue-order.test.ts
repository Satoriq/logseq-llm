import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { QueuedTurn } from '../src/contracts/plugin-contracts.ts';
import { placeQueued, withoutQueued } from '../src/chat/queue-view/queue-order.ts';

const turn = (id: string): QueuedTurn => ({
  id,
  queuedAt: 0,
  text: id,
  providerId: 'claude',
  effort: '',
  contextUuids: [],
});
const ids = (queue: readonly QueuedTurn[]): string[] => queue.map((item) => item.id);
const QUEUE = [turn('a'), turn('b'), turn('c')];
const FIRST = 1;
const SECOND = 2;
const BEYOND_THE_END = 9;

test('a queued request goes to its 1-based position, clamped, or to the end', () => {
  assert.deepEqual(ids(placeQueued(QUEUE, turn('d'))), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids(placeQueued(QUEUE, turn('d'), FIRST)), ['d', 'a', 'b', 'c']);
  assert.deepEqual(ids(placeQueued(QUEUE, turn('d'), SECOND)), ['a', 'd', 'b', 'c']);
  assert.deepEqual(ids(placeQueued(QUEUE, turn('d'), 0)), ['d', 'a', 'b', 'c']);
  assert.deepEqual(ids(placeQueued(QUEUE, turn('d'), BEYOND_THE_END)), ['a', 'b', 'c', 'd']);
});

test('a request the queue already holds moves instead of appearing twice', () => {
  assert.deepEqual(ids(placeQueued(QUEUE, turn('c'), FIRST)), ['c', 'a', 'b']);
  assert.deepEqual(ids(placeQueued(QUEUE, turn('a'))), ['b', 'c', 'a']);
});

test('removing a request the queue never held keeps the same queue', () => {
  assert.deepEqual(ids(withoutQueued(QUEUE, 'b')), ['a', 'c']);
  assert.equal(withoutQueued(QUEUE, 'missing'), QUEUE);
});
