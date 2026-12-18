import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NativeVisibleTextFilter, parseNativeAssistantText } from '../src/engine/gpu/native-chat-text.ts';

test('Qwen-style tool calls become structured calls and leave no markup in the answer', () => {
  const raw =
    'Let me look.\n<tool_call>\n{"name": "search_pages", "arguments": {"query": "Friday plan"}}\n</tool_call>';
  const parsed = parseNativeAssistantText(raw);
  assert.equal(parsed.text, 'Let me look.');
  assert.deepEqual(parsed.toolCalls, [{ function: { name: 'search_pages', arguments: { query: 'Friday plan' } } }]);
});

test('function-wrapped calls and string arguments are accepted; malformed or truncated calls are dropped', () => {
  const wrapped = parseNativeAssistantText(
    '<tool_call>{"function":{"name":"get_page","arguments":"{\\"title\\":\\"Inbox\\"}"}}</tool_call>',
  );
  assert.deepEqual(wrapped.toolCalls, [{ function: { name: 'get_page', arguments: { title: 'Inbox' } } }]);
  assert.equal(wrapped.text, '');
  const bad = parseNativeAssistantText(
    'A <tool_call>{not json}</tool_call> B <tool_call>{"name":"Bad Name","arguments":{}}</tool_call> C <tool_call>{"name":"search_pages","argu',
  );
  assert.deepEqual(bad.toolCalls, []);
  assert.equal(bad.text, 'A  B  C');
});

test('reasoning is separated from the answer, including a reply that starts inside <think>', () => {
  assert.deepEqual(parseNativeAssistantText('<think>\nweigh options\n</think>\n\nUse plan B.'), {
    text: 'Use plan B.',
    thinking: 'weigh options',
    toolCalls: [],
  });
  assert.deepEqual(parseNativeAssistantText('weigh options</think>Use plan B.'), {
    text: 'Use plan B.',
    thinking: 'weigh options',
    toolCalls: [],
  });
  assert.deepEqual(parseNativeAssistantText('<think>cut off mid-thought'), {
    text: '',
    thinking: 'cut off mid-thought',
    toolCalls: [],
  });
});

test('the streaming filter shows text as it arrives and never streams hidden markup', () => {
  const filter = new NativeVisibleTextFilter();
  const chunks = [
    'Sure',
    ', checking',
    ' now <',
    'tool_',
    'call>{"name":"search_pages",',
    '"arguments":{}}</tool',
    '_call>',
    ' done.',
  ];
  const streamed = chunks.map((chunk) => filter.push(chunk)).join('') + filter.flush();
  assert.equal(streamed, 'Sure, checking now  done.');
  const thinking = new NativeVisibleTextFilter();
  assert.equal(thinking.push('<thi') + thinking.push('nk>secret</think>Answer') + thinking.flush(), 'Answer');
});

test('a held-back "<" that never becomes a tag is released, and an unclosed hidden block is dropped', () => {
  const filter = new NativeVisibleTextFilter();
  assert.equal(filter.push('a <'), 'a ');
  assert.equal(filter.push(' b'), '< b');
  assert.equal(filter.push(' <t'), ' ');
  assert.equal(filter.flush(), '<t');
  const unclosed = new NativeVisibleTextFilter();
  assert.equal(unclosed.push('ok <tool_call>{"name":') + unclosed.flush(), 'ok ');
});
