import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ApprovalView as SharedApprovalView } from '../../core/src/contracts/approval.ts';
import type { ApprovalView as PanelApprovalView } from '../src/contracts/plugin-contracts.ts';

function asSharedCard(value: PanelApprovalView): SharedApprovalView {
  return value;
}

function asPanelCard(value: SharedApprovalView): PanelApprovalView {
  return value;
}

test('panel approval cards use the shared browser-safe contract without owning approval decisions', () => {
  const panelCard: PanelApprovalView = {
    id: 'approval-1',
    chatId: 'chat-1',
    turnId: 'turn-1',
    tool: 'banned_words',
    title: 'Review 1 block',
    target: 'a tool result',
    body: { kind: 'banned', items: [{ id: '0', text: 'private value', matches: ['private'] }] },
    warnings: ['Deny keeps the block from the model.'],
    alwaysAsk: true,
    createdAt: 1,
  };
  assert.equal(asSharedCard(panelCard).body.kind, 'banned');
  assert.equal(asPanelCard(panelCard).alwaysAsk, true);
});
