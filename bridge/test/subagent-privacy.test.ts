import { Settings } from '../src/configuration/bridge-settings/index.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientRuntime } from './fixtures/client-runtime.ts';
import { McpEndpoint } from '../src/mcp/mcp-endpoint/index.ts';
import { ToolRunner } from '../src/tools/tool-runner/index.ts';
import { EventLog } from '../src/chats/chat-event-log/index.ts';
import { AuditLog } from '../src/observability/audit-log/index.ts';
import { advancedGraphTools } from '../src/tools/advanced-graph-tools/index.ts';
import { join } from 'node:path';

const list = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
const call = (name: string) => ({
  jsonrpc: '2.0',
  id: 2,
  method: 'tools/call',
  params: { name, arguments: { title: 'AI Test', locality: 'local', subagents: false, auto: true } },
});

test('delegated MCP reads and writes keep cloud filtering, banned words, and approval cards', async () => {
  const { rt, paths } = await clientRuntime();
  const chat = await rt.store.create('privacy');
  const session = rt.mcp.sessions.create({ chatId: chat.id, turnId: 'turn', locality: 'cloud', subagents: true });
  const settings = new Settings({
    file: paths.settings,
    graph: 'AI Sandbox',
    fallback: () => ({ writes: false, edits: false, deletes: false }),
  });
  await settings.setBannedWords(['red']);
  rt.approvals.uiAttach(chat.id);
  const cards: string[] = [];
  const off = rt.turns.eventLog(chat.id).subscribe((event) => {
    if (event.type !== 'approval.request') return;
    cards.push(String(event.data.tool));
    queueMicrotask(() => {
      if (event.data.tool === 'banned_words') rt.approvals.decide(event.data.id, 'apply', { accepted: [] });
      else rt.approvals.decide(event.data.id, 'reject');
    });
  });
  try {
    const read = JSON.stringify((await rt.mcp.handle(call('get_page'), session)).body);
    assert.match(read, /AI Test 2/);
    assert.doesNotMatch(read, /Apples are red|secret|Local only note|#private/i);
    const write = JSON.stringify((await rt.mcp.handle(call('insert_blocks'), session)).body);
    assert.match(write, /Not applied/);
    assert.deepEqual(cards, ['banned_words', 'insert_blocks']);
  } finally {
    off();
    rt.mcp.sessions.revoke(session);
  }
  assert.equal(rt.mcp.sessions.find(session.token), null);
});

test('enabling raw access mid-turn cannot add unfiltered tools to a delegated token', async () => {
  let enabled = false;
  const { home } = await clientRuntime();
  const tools = advancedGraphTools({
    settings: async () => ({ enabled, localOnly: false }),
    ensureGraph: async () => assert.fail('raw tool reached graph'),
    graph: () => 'test',
    run: async () => assert.fail('raw tool ran'),
  });
  const runner = new ToolRunner({
    tools,
    events: () => new EventLog('test'),
    audit: new AuditLog(join(home, 'audit.jsonl')),
  });
  const mcp = new McpEndpoint({ runner });
  const turn = { chatId: 'chat', turnId: 'turn', locality: 'cloud' } as const;
  const session = mcp.sessions.create({ ...turn, subagents: true });
  enabled = true;
  const ordinary = mcp.sessions.create({ ...turn, subagents: false });
  for (const name of ['query_graph', 'show_graph_tree']) {
    assert.ok(JSON.stringify((await mcp.handle(list, ordinary)).body).includes(name));
    assert.ok(!JSON.stringify((await mcp.handle(list, session)).body).includes(name));
    assert.match(JSON.stringify((await mcp.handle(call(name), session)).body), /unknown tool/);
  }
});
