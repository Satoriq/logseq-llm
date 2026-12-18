import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TurnTraceRecorder, traceErrorCode, traceUsage } from '../../core/src/observability/turn-traces.ts';

test('plugin engine shares a content-free trace recorder without a provider or graph caller', () => {
  const trace = new TurnTraceRecorder({
    chatId: 'chat-1',
    turnId: 'turn-1',
    provider: 'ollama',
    model: 'gemma4:12b',
    locality: 'local',
    effort: 'auto',
  });
  trace.observe({
    type: 'model.start',
    turnId: 'turn-1',
    ts: 1,
    data: {
      callId: 'model-1',
      operation: 'chat',
      provider: 'ollama',
      model: 'gemma4:12b',
      contextTokens: 1024,
      text: 'SECRET NOTE',
    },
  });
  trace.observe({
    type: 'model.first_token',
    turnId: 'turn-1',
    ts: 2,
    data: { callId: 'model-1', thinking: 'SECRET THINKING' },
  });
  trace.observe({
    type: 'model.end',
    turnId: 'turn-1',
    ts: 3,
    data: { callId: 'model-1', ok: true, usage: { prompt_eval_count: 12, eval_count: 5 } },
  });
  trace.observe({
    type: 'tool.start',
    turnId: 'turn-1',
    ts: 4,
    data: { callId: 'tool-1', name: 'get_page', label: 'reading a private title' },
  });
  trace.observe({
    type: 'tool.end',
    turnId: 'turn-1',
    ts: 5,
    data: { callId: 'tool-1', ok: true, hiddenCount: 2, summary: 'private output' },
  });

  const snapshot = trace.finish('end');
  assert.equal(snapshot.steps.find((step) => step.id === 'model:model-1')?.usage?.inputTokens, 12);
  assert.equal(snapshot.steps.find((step) => step.id === 'tool:tool-1')?.counts?.hidden, 2);
  assert.equal(JSON.stringify(snapshot).includes('SECRET'), false);
  assert.equal(JSON.stringify(snapshot).includes('private title'), false);
});

test('plugin engine trace helpers retain only bounded numeric usage and safe reasons', () => {
  assert.deepEqual(
    traceUsage({
      prompt_tokens: 120,
      completion_tokens: 30,
      cached_tokens: 90,
      reasoning_tokens: 12,
      content: 'SECRET',
    }),
    {
      inputTokens: 120,
      outputTokens: 30,
      cacheReadTokens: 90,
      reasoningTokens: 12,
    },
  );
  assert.equal(traceErrorCode(new Error('Ollama answered 400: input length exceeds context')), 'ollama_input_too_long');
  assert.equal(traceErrorCode(new Error('SECRET private note text')), 'internal_error');
});
