import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readApprovalView } from '../../core/src/contracts/approval-view-reader.ts';
import { parseBridgeEvent, readBridgeEventEnvelope } from '../../core/src/contracts/bridge-event-parser.ts';
import { BRIDGE_EVENT, isApprovalEvent } from '../../core/src/contracts/bridge-events.ts';
import { readTurnTrace } from '../../core/src/observability/turn-trace-reader.ts';

const TURN_ID = 'turn-1';
const CARD_ID = 'card-1';
const CARD_TITLE = 'Add 1 block';
const PAGE_LABEL = 'Page';
const BODY_TEXT = 'x';
const PLACE = { seq: 3, epoch: 'epoch-1', ts: 1_000, turnId: TURN_ID };

const raw = (type: string, data: unknown): Record<string, unknown> => ({ ...PLACE, type, data });

const card = (body: unknown): Record<string, unknown> => ({
  id: CARD_ID,
  chatId: 'chat-1',
  turnId: TURN_ID,
  createdAt: 5,
  tool: 'add_blocks',
  title: CARD_TITLE,
  target: 'page',
  warnings: [],
  body,
});

const trace = (steps: unknown[]): Record<string, unknown> => ({
  version: 1,
  chatId: 'chat-1',
  turnId: TURN_ID,
  provider: 'ollama',
  model: 'gemma4:12b',
  locality: 'local',
  effort: 'auto',
  startedAt: 1,
  steps,
});

test('a known event keeps its place and gets typed, defaulted data', () => {
  const event = parseBridgeEvent(raw(BRIDGE_EVENT.toolEnd, { callId: 'call-1', ok: 'yes', hiddenCount: 2 }));
  assert.deepEqual(event, {
    ...PLACE,
    type: BRIDGE_EVENT.toolEnd,
    data: { callId: 'call-1', ok: false, hiddenCount: 2 },
  });
});

test('fields of the wrong type are dropped, never passed on raw', () => {
  const event = parseBridgeEvent(raw(BRIDGE_EVENT.turnEnd, { stopReason: 7, elapsedMs: '12', fast: true }));
  assert.deepEqual(event?.data, { fast: true });
  const sources = parseBridgeEvent(
    raw(BRIDGE_EVENT.ragContext, { sources: [{ uuid: 'u', label: PAGE_LABEL }, { uuid: 1 }, null] }),
  );
  assert.deepEqual(sources?.data, { sources: [{ uuid: 'u', label: PAGE_LABEL }] });
});

test('an unknown type or a broken envelope is no event, but an unknown type keeps its cursor', () => {
  assert.equal(parseBridgeEvent(raw('model.start', {})), null);
  assert.equal(readBridgeEventEnvelope(raw('model.start', {}))?.seq, PLACE.seq);
  assert.equal(parseBridgeEvent({ ...raw(BRIDGE_EVENT.notice, {}), seq: '3' }), null);
  assert.equal(parseBridgeEvent(null), null);
  assert.equal(parseBridgeEvent(raw('constructor', {})), null);
});

test('requests that act on Logseq need every field', () => {
  assert.equal(parseBridgeEvent(raw(BRIDGE_EVENT.editorRenamePage, { id: 'r', oldTitle: 'A', newTitle: 'B' })), null);
  assert.equal(parseBridgeEvent(raw(BRIDGE_EVENT.notesSearch, { id: 's', query: 'q' })), null);
  const search = parseBridgeEvent(raw(BRIDGE_EVENT.notesSearch, { id: 's', query: 'q', graph: 'g', locality: 'x' }));
  assert.deepEqual(search?.data, { id: 's', query: 'q', graph: 'g', locality: 'cloud' });
});

test('an approval card is checked down to its body', () => {
  const diffs = { kind: 'diffs', items: [{ before: 'a', after: 'b' }] };
  assert.deepEqual(readApprovalView(card(diffs))?.body, diffs);
  assert.equal(readApprovalView(card({ kind: 'diffs', items: [{ before: 'a' }] })), null);
  assert.equal(readApprovalView(card({ kind: 'script', text: BODY_TEXT })), null);
  assert.equal(readApprovalView({ ...card({ kind: 'text', text: BODY_TEXT }), warnings: [1] }), null);
  const banned = { kind: 'banned', items: [{ id: 'b1', text: BODY_TEXT, matches: ['secret'] }] };
  assert.deepEqual(readApprovalView(card(banned))?.body, banned);

  const request = parseBridgeEvent(raw(BRIDGE_EVENT.approvalRequest, { ...card(diffs), auto: 'no', graceMs: 900 }));
  assert.ok(request && isApprovalEvent(request));
  assert.equal(request.type === BRIDGE_EVENT.approvalRequest && request.data.graceMs, 900);
  assert.equal(request.type === BRIDGE_EVENT.approvalRequest && 'auto' in request.data, false);
  const resolved = parseBridgeEvent(raw(BRIDGE_EVENT.approvalResolved, { id: CARD_ID, outcome: 'maybe' }));
  assert.equal(resolved, null);
});

test('a turn trace holds identifiers and numbers only, for its own turn', () => {
  const step = {
    id: 'model:1',
    kind: 'model',
    operation: 'chat',
    status: 'ok',
    startedAt: 2,
    usage: { inputTokens: 9 },
  };
  assert.deepEqual(readTurnTrace(trace([step]), TURN_ID)?.steps, [step]);
  assert.equal(readTurnTrace(trace([step]), 'turn-2'), null);
  assert.equal(readTurnTrace(trace([{ ...step, operation: 'a note with spaces' }]), TURN_ID), null);
  assert.equal(readTurnTrace(trace([{ ...step, kind: 'shell' }]), TURN_ID), null);
  const traced = parseBridgeEvent(raw(BRIDGE_EVENT.turnTrace, { trace: trace([]) }));
  assert.equal(traced?.type, BRIDGE_EVENT.turnTrace);
  assert.equal(parseBridgeEvent(raw(BRIDGE_EVENT.turnTrace, { trace: { ...trace([]), turnId: 'other' } })), null);
});

test('notice codes survive the wire and unrecognized codes never enter support logs', () => {
  for (const code of ['context.graph_read', 'constructor', 'PRIVATE', undefined]) {
    const message = 'omitted due to timeout';
    assert.deepEqual(
      parseBridgeEvent(raw('notice', { message, code }))?.data,
      code === 'context.graph_read' ? { message, code } : { message },
    );
  }
});
