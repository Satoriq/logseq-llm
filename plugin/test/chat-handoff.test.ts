import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handOffMessages } from '../src/panel/chat-handoff.ts';
import type { ChatState } from '../src/contracts/plugin-contracts.ts';

test('a chat carries its words to the other engine, without tool calls, results or empty turns', () => {
  const messages = [
    { id: '1', role: 'user', ts: 1, parts: [{ type: 'text', text: 'What is on my Plans page?' }] },
    {
      id: '2',
      role: 'assistant',
      ts: 2,
      parts: [
        { type: 'tool_call', id: 't', name: 'get_page', args: {} },
        { type: 'tool_result', id: 't', content: 'raw page' },
        { type: 'text', text: 'Three plans.' },
        { type: 'text', text: 'Want details?' },
      ],
    },
    { id: '3', role: 'assistant', ts: 3, parts: [{ type: 'tool_call', id: 'u', name: 'search', args: {} }] },
  ] as unknown as ChatState['messages'];
  assert.deepEqual(handOffMessages({ messages }), [
    { role: 'user', text: 'What is on my Plans page?' },
    { role: 'assistant', text: 'Three plans.\n\nWant details?' },
  ]);
});
