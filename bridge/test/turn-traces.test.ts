import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TraceLog, TurnTraceRecorder, traceErrorCode, traceUsage } from '../src/observability/turn-traces/index.ts';

test('turn trace keeps timings and counters while rejecting human-facing event text', () => {
  const recorder = new TurnTraceRecorder({
    chatId: 'chat-1',
    turnId: 'turn-1',
    provider: 'ollama',
    model: 'qwen3:latest',
    locality: 'local',
    effort: 'auto',
  });
  recorder.start({ id: 'retrieval', kind: 'retrieval', operation: 'retrieve_notes' });
  recorder.end('retrieval', { counts: { candidates: 30, sources: 8 } });
  recorder.observe({
    type: 'model.start',
    turnId: 'turn-1',
    ts: Date.now(),
    data: { callId: 'chat-1', operation: 'chat', provider: 'ollama', model: 'qwen3:latest', contextWindowTokens: 4096 },
  });
  recorder.observe({
    type: 'model.first_token',
    turnId: 'turn-1',
    ts: Date.now(),
    data: { callId: 'chat-1', text: 'SECRET first model text' },
  });
  recorder.observe({
    type: 'model.end',
    turnId: 'turn-1',
    ts: Date.now(),
    data: {
      callId: 'chat-1',
      ok: true,
      usage: { inputTokens: 321, outputTokens: 45, cacheReadTokens: 222 },
      contextTokens: 321,
      contextWindowTokens: 4096,
      message: 'SECRET model error',
    },
  });
  recorder.observe({
    type: 'tool.start',
    turnId: 'turn-1',
    ts: Date.now(),
    data: { callId: 'tool-1', name: 'search_knowledge', label: 'SECRET note title' },
  });
  recorder.observe({
    type: 'tool.end',
    turnId: 'turn-1',
    ts: Date.now(),
    data: { callId: 'tool-1', ok: true, summary: 'SECRET tool result', hiddenCount: 2 },
  });
  recorder.observe({
    type: 'approval.request',
    turnId: 'turn-1',
    ts: Date.now(),
    data: { id: 'approval-1', tool: 'update_block', body: 'SECRET approval preview' },
  });
  recorder.observe({
    type: 'approval.resolved',
    turnId: 'turn-1',
    ts: Date.now(),
    data: { id: 'approval-1', outcome: 'rejected', note: 'SECRET user explanation' },
  });

  const trace = recorder.finish('end');
  const serialized = JSON.stringify(trace);
  assert.ok(!serialized.includes('SECRET'), 'a trace must never become a note, prompt, output, or approval-text store');
  const model = trace.steps.find((step) => step.id === 'model:chat-1');
  assert.deepEqual(model?.usage, { inputTokens: 321, outputTokens: 45, cacheReadTokens: 222 });
  assert.equal(model?.counts?.contextWindowTokens, 4096);
  assert.equal(model?.counts?.contextTokens, 321);
  assert.equal(typeof model?.ttftMs, 'number');
  assert.equal(trace.steps.find((step) => step.id === 'tool:tool-1')?.counts?.hidden, 2);
  assert.equal(trace.steps.find((step) => step.id === 'approval:approval-1')?.status, 'rejected');
});

test('turn trace normalizes provider usage and safe error reasons', () => {
  assert.deepEqual(traceUsage({ prompt_tokens: 120, completion_tokens: 30, cached_tokens: 90, reasoning_tokens: 12 }), {
    inputTokens: 120,
    outputTokens: 30,
    cacheReadTokens: 90,
    reasoningTokens: 12,
  });
  assert.equal(
    traceErrorCode(new Error('Ollama answered 400: input length exceeds the context')),
    'ollama_input_too_long',
  );
  assert.equal(traceErrorCode(new Error('unrecognizable details that must not persist')), 'internal_error');
});

test('deleting a chat removes its append-only trace lines', async () => {
  const root = await mkdtemp(join(tmpdir(), 'lsai-turn-traces-'));
  const log = new TraceLog(join(root, 'traces.jsonl'));
  const trace = (chatId: string, turnId: string) => {
    const recorder = new TurnTraceRecorder({
      chatId,
      turnId,
      provider: 'echo',
      model: 'echo',
      locality: 'local',
      effort: 'auto',
    });
    recorder.start({ id: 'retrieval', kind: 'retrieval', operation: 'retrieve_notes' });
    return recorder.finish('end');
  };
  await log.record(trace('chat-delete', 'turn-delete'));
  await log.record(trace('chat-delete-other', 'turn-delete-other'));
  await log.record(trace('chat-keep', 'turn-keep'));
  await log.forget('chat-delete');
  const content = await readFile(log.file, 'utf8');
  assert.doesNotMatch(content, /"chatId":"chat-delete"/);
  assert.match(content, /chat-delete-other/, 'a prefix match must not erase another chat');
  assert.match(content, /chat-keep/);
});
