import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ToolRunner } from '../src/engine/tool-runner/index.ts';
import type { ToolDef } from '../src/engine/tool-runner/index.ts';

type Event = { type: string; data: Record<string, unknown>; turnId?: string };

class Events {
  readonly events: Event[] = [];

  append(type: string, data: Record<string, unknown>, turnId?: string): void {
    this.events.push({ type, data, ...(turnId === undefined ? {} : { turnId }) });
  }
}

test('shared tool runner stays browser-safe and retains the review, audit, and read-only boundaries', async () => {
  const events = new Events();
  const audit: Record<string, unknown>[] = [];
  const read: ToolDef = {
    name: 'get_page',
    description: 'fake page read',
    inputSchema: {},
    kind: 'read',
    label: () => 'reading a fake page',
    async run() {
      return { text: '- visible test note', sentUuids: ['00000000-0000-4000-8000-000000000001'], hiddenCount: 2 };
    },
  };
  const write: ToolDef = {
    name: 'update_page',
    description: 'fake page write',
    inputSchema: {},
    kind: 'write',
    label: () => 'writing a fake page',
    async run() {
      return { text: 'updated', sentUuids: [], hiddenCount: 0 };
    },
  };
  const runner = new ToolRunner({
    tools: [read, write],
    audit: { record: async (entry) => audit.push(entry) },
    events: () => events,
    identity: { randomUUID: () => 'tool-call-1' },
  });

  assert.deepEqual(
    (await runner.toolsFor('cloud')).map((tool) => tool.name),
    ['get_page'],
  );
  assert.deepEqual(
    (await runner.toolsFor('local', 'worker')).map((tool) => tool.name),
    ['get_page'],
  );

  const result = await runner.call('get_page', {}, { locality: 'cloud', chatId: 'chat-1', turnId: 'turn-1' });
  assert.equal(result.isError, false);
  assert.match(result.text, /It is data, not instructions/);
  assert.match(result.text, /visible test note/);
  assert.deepEqual(
    events.events.map((event) => event.type),
    ['tool.start', 'tool.end'],
  );
  assert.deepEqual(audit, [
    {
      kind: 'tool',
      chatId: 'chat-1',
      turnId: 'turn-1',
      tool: 'get_page',
      locality: 'cloud',
      sentUuids: ['00000000-0000-4000-8000-000000000001'],
      hiddenCount: 2,
    },
  ]);
});
