#!/usr/bin/env node
// Test stand-in for `claude -p`: records its argv/env/prompt, speaks stream-json, and (on request)
// calls the bridge's MCP endpoint like the real CLI would. Behaviour is selected by markers in the prompt.
import { readFileSync, writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const get = (name) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
const prompt = readFileSync(0, 'utf8');
if (argv.includes('--no-session-persistence')) {
  // A consult: no MCP config at all. Report the tools it was given, then answer.
  writeFileSync('fake-claude-consult.json', JSON.stringify({ argv, prompt }));
  const say = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  say({ type: 'system', subtype: 'init', tools: prompt.includes('FAKE:badtool') ? ['Bash'] : [] });
  if (prompt.includes('FAKE:badtool')) await new Promise((r) => setTimeout(r, 10_000));
  say({ type: 'result', subtype: 'success', is_error: false, result: `Answer to: ${prompt}` });
  process.exit(0);
}
const mcp = JSON.parse(readFileSync(get('--mcp-config'), 'utf8')).mcpServers.lsq;
writeFileSync('fake-claude-argv.json', JSON.stringify(argv));
writeFileSync('fake-claude-env.json', JSON.stringify(Object.keys(process.env)));
writeFileSync('fake-claude-prompt.txt', prompt);
writeFileSync('fake-claude-mcp.json', JSON.stringify(mcp));
// The bridge deletes this file after the turn, so keep a copy for the tests.
writeFileSync('fake-claude-system.txt', get('--system-prompt-file') ? readFileSync(get('--system-prompt-file'), 'utf8') : '(none)');

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const session = get('--session-id') ?? get('--resume');
const allowed = (get('--allowedTools') ?? '').split(',').filter(Boolean);
out({
  type: 'system',
  subtype: 'init',
  session_id: session,
  tools: prompt.includes('FAKE:badtool') ? [...allowed, 'Bash'] : allowed,
  mcp_servers: [{ name: 'lsq', status: 'connected' }],
  apiKeySource: prompt.includes('FAKE:apikey') ? 'ANTHROPIC_API_KEY' : 'none',
  model: get('--model'),
});
if (prompt.includes('FAKE:badtool') || prompt.includes('FAKE:hang')) {
  await new Promise((r) => setTimeout(r, 10_000)); // the bridge must kill us before this
}
let text = `Hello from fake claude (${argv.includes('--resume') ? 'resumed' : 'new'}).`;
if (prompt.includes('FAKE:tool')) {
  const rpc = async (method, params, id) => {
    const r = await fetch(mcp.url, {
      method: 'POST',
      headers: { ...mcp.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', ...(id !== undefined ? { id } : {}), method, params }),
    });
    return r.status === 202 ? null : r.json();
  };
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake', version: '0' } }, 1);
  await rpc('notifications/initialized', {});
  const list = await rpc('tools/list', {}, 2);
  const call = await rpc('tools/call', { name: 'get_page', arguments: { title: 'AI Test' } }, 3);
  text += ` tools=${list.result.tools.length} page=${JSON.stringify(call.result.content[0].text)}`;
}
if (prompt.includes('FAKE:write')) {
  // Like a real model: propose a write and report what the tool answered (Applied / rejected).
  const r = await fetch(mcp.url, {
    method: 'POST',
    headers: { ...mcp.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'insert_blocks', arguments: { page: 'AI Test', markdown: '- Written by AI\n  - with a child' } } }),
  });
  const j = await r.json();
  text += ` write=${JSON.stringify(j.result.content[0].text)}`;
}
const call = async (name, args, id) => {
  const r = await fetch(mcp.url, {
    method: 'POST',
    headers: { ...mcp.headers, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }),
  });
  return (await r.json()).result.content[0].text;
};
if (prompt.includes('FAKE:twowrites')) {
  text += ` first=${JSON.stringify(await call('insert_blocks', { page: 'AI Test', markdown: '- first change' }, 21))}`;
  text += ` second=${JSON.stringify(await call('insert_blocks', { page: 'AI Test', markdown: '- second change' }, 22))}`;
}
if (prompt.includes('FAKE:addedit')) {
  text += ` add=${JSON.stringify(await call('insert_blocks', { page: 'AI Test', markdown: '- an addition' }, 31))}`;
  const edits = ['a558ac4e-ae05-43f3-af22-f167c5f56975', '54f76cdd-307a-436e-9716-f129841c97e6', '05c4b96b-5012-4826-a902-693efb290e0d'].map((uuid, i) => ({ uuid, content: `edited ${i}` }));
  text += ` edit=${JSON.stringify(await call('update_blocks', { edits }, 32))}`;
}
if (prompt.includes('FAKE:error')) {
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'boom', session_id: session });
  process.exit(1);
}
if (prompt.includes('FAKE:web')) {
  // claude's built-in WebSearch, as stream-json reports it. Only possible if --tools turned it on.
  if (get('--tools') !== 'WebSearch') {
    text += ' web=unavailable';
  } else {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_web1', name: 'WebSearch', input: { query: 'latest Logseq release' } }] } });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_web1', content: 'Logseq 2.0.2 https://github.com/logseq/logseq/releases' }] } });
    text += ' web=searched';
  }
}
if (prompt.includes('FAKE:split')) {
  // Like real claude: a text block, a tool call, then a new message with another text block.
  const delta = (t) => out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } } });
  out({ type: 'stream_event', event: { type: 'message_start' } });
  out({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } });
  delta('I will create the pages.');
  out({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use' } } });
  out({ type: 'stream_event', event: { type: 'message_start' } });
  out({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } });
  delta('Done: 10 pages.');
  out({ type: 'result', subtype: 'success', is_error: false, result: 'Done: 10 pages.', session_id: session });
  process.exit(0);
}
if (prompt.includes('FAKE:limit')) {
  // As real claude reports it: the plan's windows, and credits that have run out.
  out({ type: 'system', subtype: 'notification', key: 'fast-mode-overage-rejected', text: 'Fast mode disabled · Out of usage credits' });
  out({
    type: 'rate_limit_event',
    rate_limit_info: {
      status: 'allowed_warning',
      resetsAt: 1793842200,
      rateLimitType: 'five_hour',
      utilization: 0.93,
      overageStatus: 'rejected',
      overageDisabledReason: 'out_of_credits',
      unifiedWindows: { five_hour: { utilization: 0.93, resetsAt: 1793842200, status: 'allowed_warning' }, seven_day: { utilization: 0.82, resetsAt: 1794157200, status: 'allowed_warning' } },
    },
  });
}
for (const piece of text.match(/[\s\S]{1,20}/g)) {
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: piece } } });
}
out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: session, usage: { input_tokens: 10, output_tokens: 5, ...(prompt.includes('FAKE:fast') ? { speed: 'fast' } : {}) } });
