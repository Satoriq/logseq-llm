import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalView } from '../src/contracts/plugin-contracts.ts';
import {
  applyLabel,
  approvalKind,
  canUndo,
  groupSummary,
  headTitle,
  isBatch,
  outlineRows,
  pendingApproval,
  resolvedState,
  resolvedStatus,
  sendingState,
  splitTitle,
} from '../src/chat/approval-cards/approval-card-view.ts';
import { APPROVAL_TEXT } from '../src/chat/approval-cards/approval-cards-constants.ts';

const CARD_TITLE = 'Update current journal';
const DETAIL = '2 blocks';
const QUESTION = '?';
const PAGE_LINE = '- A';
const ROWS = ['first', 'nested', 'deeper', 'plain'] as const;
const view = (extra: Partial<ApprovalView> = {}): ApprovalView => ({
  id: 'card-1',
  chatId: 'chat-1',
  turnId: 'turn-1',
  createdAt: 1,
  tool: 'update_blocks',
  title: CARD_TITLE,
  target: 'page',
  warnings: ['careful'],
  body: { kind: 'diff', before: 'a', after: 'b' },
  ...extra,
});
const consult = view({ tool: 'consult_cloud', body: { kind: 'text', text: QUESTION } });
const banned = view({ body: { kind: 'banned', items: [] } });

test('a card is a change, a cloud question or a banned-words review, and its snapshot is a copy', () => {
  assert.equal(approvalKind(view()), 'change');
  assert.equal(approvalKind(consult), 'consult');
  assert.equal(approvalKind(banned), 'banned');
  const source = view({ auto: true });
  const snapshot = pendingApproval(source, 'applying');
  assert.deepEqual(snapshot, {
    id: 'card-1',
    title: CARD_TITLE,
    target: 'page',
    tool: 'update_blocks',
    warnings: ['careful'],
    reviewable: false,
    kind: 'change',
    state: 'applying',
  });
  assert.notEqual(snapshot.warnings, source.warnings);
});

test('the title splits at its verb, and deletes say Delete', () => {
  assert.deepEqual(splitTitle(CARD_TITLE), { verb: 'Update', rest: ' current journal' });
  assert.equal(applyLabel('remove_blocks'), APPROVAL_TEXT.action.delete);
  assert.equal(applyLabel('remove_pages'), APPROVAL_TEXT.action.delete);
  assert.equal(applyLabel('update_blocks'), APPROVAL_TEXT.action.apply);
});

test('an outline keeps its levels, two spaces each', () => {
  const rows = outlineRows('- first\n  - nested\n      - deeper\nplain');
  assert.deepEqual(
    rows.map((row) => row.text),
    ROWS,
  );
  assert.deepEqual(
    rows.map((row) => row.indentPx),
    [0, 14, 42, 0],
  );
});

test('only a batch keeps Abort while it applies', () => {
  const pair = { before: 'a', after: 'b' };
  assert.equal(isBatch(view({ body: { kind: 'diffs', items: [pair, pair] } })), true);
  assert.equal(isBatch(view({ body: { kind: 'diffs', items: [pair] } })), false);
  assert.equal(isBatch(view({ tool: 'remove_pages', body: { kind: 'remove', text: PAGE_LINE } })), true);
  assert.equal(isBatch(view()), false);
});

test('each kind of card says what its answer is doing and how it ended', () => {
  assert.equal(sendingState('change', 'apply-all'), 'applying…');
  assert.equal(sendingState('consult', 'apply'), 'sending…');
  assert.equal(sendingState('banned', 'reject'), 'denying…');
  assert.equal(sendingState('banned', 'abort'), 'stopping…');
  assert.equal(resolvedState('consult', 'applied', ''), 'answered');
  assert.equal(resolvedState('change', 'aborted', 'stopped after 1'), 'aborted (stopped after 1)');
  assert.equal(resolvedState('change', 'aborted', 'aborted'), 'aborted');
  assert.equal(resolvedState('banned', 'aborted', 'why'), 'question stopped');
  assert.equal(resolvedStatus(view(), 'failed', 'boom'), APPROVAL_TEXT.failed('boom'));
  assert.equal(resolvedStatus(banned, 'applied', DETAIL), DETAIL);
  assert.equal(resolvedStatus(view(), 'applied', DETAIL), APPROVAL_TEXT.done(DETAIL));
  assert.equal(resolvedStatus(view({ auto: true }), 'applied', DETAIL), '');
  assert.equal(resolvedStatus(view(), 'rejected', DETAIL), '');
});

test('a memory saved without asking says what was saved, and offers Undo until it is taken back', () => {
  const added = view({ tool: 'remember', undoable: true, body: { kind: 'text', text: 'Likes tea' } });
  assert.equal(headTitle(added), 'Remembered: Likes tea');
  const pair = { before: 'Likes tea', after: 'Likes coffee' };
  assert.equal(
    headTitle(view({ undoable: true, body: { kind: 'diffs', items: [pair] } })),
    'Updated memory: Likes coffee',
  );
  assert.equal(headTitle(view()), CARD_TITLE);
  assert.equal(canUndo(added, 'applied'), true);
  assert.equal(canUndo(added, 'aborted'), false);
  assert.equal(canUndo(view({ auto: true }), 'applied'), false);
  assert.equal(resolvedState('change', 'aborted', 'undone'), 'undone');
});

test('a group counts what was applied only next to something else', () => {
  const allApplied = groupSummary(['applied', 'applied']);
  assert.equal(allApplied.text, APPROVAL_TEXT.group.changes(2));
  assert.equal(allApplied.open, 0);
  const mixed = groupSummary(['applied', 'rejected', null]);
  assert.equal(mixed.text, '3 changes · 1 applied · 1 not applied · 1 in progress');
  assert.equal(mixed.open, 1);
});
