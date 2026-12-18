import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Job } from '../src/contracts/plugin-contracts.ts';
import { draftReply, jobActions, jobChatId, jobStateText, requestText } from '../src/chat/inbox-view/inbox-job-view.ts';
import { INBOX_TEXT } from '../src/chat/inbox-view/inbox-view-constants.ts';

const CHAT_ID = 'chat-1';
const REPLY = 'A reply.';
const REQUEST = 'Request';
const job = (state: Job['state'], extra: Partial<Job> = {}): Job => ({
  id: 'job-1',
  block: 'block-1',
  page: 'Page',
  text: REQUEST,
  state,
  ...extra,
});
const names = (state: Job['state']): string[] => jobActions(state).map((action) => action.name);

test('a draft is applied or rejected; a request that never ran or stopped is run or dismissed', () => {
  assert.deepEqual(names('draft'), ['reject', 'apply']);
  assert.deepEqual(names('backlog'), ['dismiss', 'run']);
  assert.deepEqual(names('failed'), ['dismiss', 'run']);
  for (const state of ['queued', 'working', 'applying', 'applied', 'rejected'] as const) {
    assert.deepEqual(names(state), []);
  }
  assert.deepEqual(
    jobActions('failed').map((action) => action.decision),
    ['reject', 'run'],
  );
});

test('the state line gives way to a change card, and a queued request has no chat to open yet', () => {
  assert.equal(jobStateText(job('working')), INBOX_TEXT.state.working);
  assert.equal(jobStateText(job('draft')), null);
  assert.equal(jobStateText(job('working', { card: {} as Job['card'] })), null);
  assert.equal(jobChatId(job('queued', { chatId: CHAT_ID })), null);
  assert.equal(jobChatId(job('working', { chatId: CHAT_ID })), CHAT_ID);
  assert.equal(jobChatId(job('working')), null);
});

test('a request reads as one line and only a draft shows its reply', () => {
  assert.equal(requestText('  Ask\n\tabout   this '), 'Ask about this');
  assert.equal(draftReply(job('draft', { reply: REPLY })), REPLY);
  assert.equal(draftReply(job('draft', { reply: '' })), '');
  assert.equal(draftReply(job('draft')), null);
  assert.equal(draftReply(job('working', { reply: REPLY })), null);
});
