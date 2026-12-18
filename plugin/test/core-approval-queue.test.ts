import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApprovalQueue } from '../../core/src/approvals/approval-queue.ts';
import type { ApprovalEventSink } from '../../core/src/approvals/approval-queue.ts';

class Events implements ApprovalEventSink {
  readonly events: { type: string; data: Record<string, unknown>; turnId?: string }[] = [];

  append(type: string, data: Record<string, unknown>, turnId?: string): void {
    this.events.push({ type, data, ...(turnId === undefined ? {} : { turnId }) });
  }
}

test('shared approval queue runs with only browser-safe event and identity ports', async () => {
  const events = new Events();
  const queue = new ApprovalQueue({
    events: () => events,
    requireUi: false,
    createId: () => 'approval-1',
    now: () => 7,
  });
  const waiting = queue.request('chat-1', 'turn-1', {
    tool: 'update_blocks',
    title: 'Edit one block',
    target: 'a visible block',
    body: { kind: 'diff', before: 'before', after: 'after' },
    warnings: [],
  });

  const [card] = queue.pending('chat-1');
  assert.equal(card?.id, 'approval-1');
  assert.equal(queue.decide('approval-1', 'apply-all'), true);
  const result = await waiting;
  assert.equal(result.decision.decision, 'apply');
  assert.equal(queue.isTrusted('turn-1'), true);
  assert.deepEqual(
    events.events.map((event) => event.type),
    ['approval.request', 'approval.applying'],
  );
});
