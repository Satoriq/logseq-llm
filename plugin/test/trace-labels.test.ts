import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TurnTrace, TurnTraceStep } from '../src/contracts/plugin-contracts.ts';
import {
  activityUsage,
  compactTokenLabel,
  contextPercent,
  countsLabel,
  inspectorSummary,
  latestContext,
  operationLabel,
  stepDetails,
  traceDuration,
  usageLabel,
} from '../src/chat/turn-inspector/trace-labels.ts';
import { TURN_INSPECTOR_TEXT } from '../src/chat/turn-inspector/turn-inspector-constants.ts';

const step = (extra: Partial<TurnTraceStep>): TurnTraceStep => ({
  id: 'step',
  kind: 'model',
  operation: 'chat',
  status: 'ok',
  startedAt: 0,
  ...extra,
});
const trace = (steps: TurnTraceStep[], durationMs?: number): TurnTrace => ({
  version: 1,
  chatId: 'chat',
  turnId: 'turn',
  provider: 'ollama',
  model: 'qwen',
  locality: 'local',
  effort: 'auto',
  startedAt: 0,
  steps,
  ...(durationMs === undefined ? {} : { durationMs }),
});

test('activity labels compact both pairs and omit absent pairs', () => {
  assert.equal(
    activityUsage({ inputTokens: 10, outputTokens: 456, cacheReadTokens: 24401, cacheWriteTokens: 8730 }),
    'Tokens: 10/456, Cache: 24k/8.7k',
  );
  assert.equal(activityUsage({ cacheWriteTokens: 0 }), 'Cache: –/0');
  assert.equal(activityUsage({}), null);
});

test('durations and token counts read at a glance', () => {
  assert.equal(traceDuration(undefined), TURN_INSPECTOR_TEXT.running);
  assert.equal(traceDuration(240), '240 ms');
  assert.equal(compactTokenLabel(999), '999');
  assert.equal(compactTokenLabel(1_000), '1k');
  assert.equal(compactTokenLabel(1_250), '1.3k');
  assert.equal(compactTokenLabel(12_400), '12k');
  assert.equal(contextPercent({ used: 1_200, window: 4_096 }), 29);
  assert.equal(contextPercent({ used: 9_000, window: 4_096 }), 100);
});

test('a known operation gets its name; any other shows its kind and id', () => {
  assert.equal(operationLabel(step({ operation: 'rag_rerank' })), 'Rerank note candidates');
  assert.equal(operationLabel(step({ kind: 'tool', operation: 'read_page' })), 'Tool · read page');
  assert.equal(operationLabel(step({ kind: 'approval', operation: 'update-blocks' })), 'Approval · update blocks');
  assert.equal(operationLabel(step({ kind: 'retrieval', operation: 'custom_thing' })), 'custom thing');
});

test('usage and counts keep a fixed order, and hidden notes count only when there were some', () => {
  assert.equal(usageLabel({ outputTokens: 80, inputTokens: 1_200 }), '1,200 in · 80 out');
  assert.equal(usageLabel({}), null);
  assert.equal(countsLabel({ hidden: 0, sources: 3 }), '3 sources');
  assert.equal(countsLabel({ hidden: 2 }), '2 hidden');
  assert.equal(countsLabel(undefined), null);
});

test("a step's details end with its context use and its error code", () => {
  const details = stepDetails(
    step({
      ttftMs: 500,
      usage: { inputTokens: 3_000 },
      counts: { contextWindowTokens: 8_192 },
      error: 'ollama_http_400',
    }),
  );
  assert.equal(details, 'first token 500 ms · 3,000 in · context 3,000 / 8,192 · ollama http 400');
  assert.equal(stepDetails(step({})), '');
});

test('the summary counts calls, tools and approvals, and the latest context use wins', () => {
  const steps = [
    step({ counts: { contextTokens: 100, contextWindowTokens: 1_000 } }),
    step({ kind: 'tool', operation: 'read_page' }),
    step({ usage: { inputTokens: 300 }, counts: { contextWindowTokens: 2_000 } }),
    step({ kind: 'approval', operation: 'add', counts: { contextTokens: 5, contextWindowTokens: 0 } }),
  ];
  assert.equal(inspectorSummary(trace(steps)), 'running · 2 model calls · 1 tool · 1 approval');
  assert.deepEqual(latestContext(trace(steps)), { used: 300, window: 2_000 });
  assert.equal(latestContext(trace([])), null);
});
