#!/usr/bin/env node
// Test stand-in for `claude -p`: records its argv/env/prompt, speaks stream-json, and (on request)
// calls the bridge's MCP endpoint like the real CLI would. Behaviour is selected by markers in the prompt.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const get = (name) => {
  const i = argv.indexOf(name);
  return i === -1 ? undefined : argv[i + 1];
};
if (argv.includes('--no-session-persistence') && get('--input-format') === 'stream-json') {
  const { createInterface } = await import('node:readline');
  for await (const line of createInterface({ input: process.stdin })) {
    const request = JSON.parse(line);
    if (request.request?.subtype !== 'initialize' || get('--tools') !== '') process.exit(1);
    const models = [
      { value: 'sonnet', displayName: 'Sonnet 5.5' },
      { value: 'claude-future', displayName: 'Future' },
      { value: '--unsafe', displayName: 'Invalid' },
    ];
    console.log(
      JSON.stringify({ type: 'control_response', response: { request_id: request.request_id, response: { models } } }),
    );
    break;
  }
  process.exit(0);
}
const rawInput = readFileSync(0, 'utf8');
const inputFormat = get('--input-format') ?? 'text';
let input;
let prompt = rawInput;
if (inputFormat === 'stream-json') {
  input = JSON.parse(rawInput);
  const content = input?.message?.content;
  prompt = Array.isArray(content)
    ? content
        .filter((part) => part?.type === 'text')
        .map((part) => String(part.text ?? ''))
        .join('\n')
    : '';
}
if (argv.includes('--no-session-persistence')) {
  // A consult: no MCP config at all. Report the tools it was given, then answer.
  writeFileSync('fake-claude-consult.json', JSON.stringify({ argv, prompt }));
  const say = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  say({
    type: 'system',
    subtype: 'init',
    tools: prompt.includes('FAKE:force-task') ? [...allowed, 'Task'] : prompt.includes('FAKE:badtool') ? ['Bash'] : [],
  });
  if (prompt.includes('FAKE:badtool')) await new Promise((r) => setTimeout(r, 10_000));
  say({ type: 'result', subtype: 'success', is_error: false, result: `Answer to: ${prompt}` });
  process.exit(0);
}
if (prompt.trim() === '/compact') {
  // A compress call: no MCP config and no tools. Report a boundary like the real CLI, then a result.
  // The bridge passes no test environment, so a test picks a behaviour with this file in the cwd.
  const mode = existsSync('fake-claude-compact-mode.txt')
    ? readFileSync('fake-claude-compact-mode.txt', 'utf8').trim()
    : '';
  writeFileSync('fake-claude-compact.json', JSON.stringify({ argv, prompt }));
  const say = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  say({ type: 'system', subtype: 'init', session_id: get('--resume'), tools: mode === 'badtool' ? ['Bash'] : [] });
  if (mode === 'badtool' || mode === 'hang') await new Promise((r) => setTimeout(r, 10_000));
  if (mode === 'refuse') {
    say({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: "/compact isn't available in this environment.",
    });
    process.exit(0);
  }
  say({
    type: 'system',
    subtype: 'compact_boundary',
    session_id: get('--resume'),
    compact_metadata: { trigger: 'manual', pre_tokens: 34723, post_tokens: 6688 },
  });
  say({ type: 'result', subtype: 'success', is_error: false, result: '', session_id: get('--resume') });
  process.exit(0);
}
const mcp = JSON.parse(readFileSync(get('--mcp-config'), 'utf8')).mcpServers.lsq;
writeFileSync('fake-claude-argv.json', JSON.stringify(argv));
writeFileSync('fake-claude-input.json', JSON.stringify({ inputFormat, input }));
writeFileSync('fake-claude-env.json', JSON.stringify(Object.keys(process.env)));
writeFileSync('fake-claude-prompt.txt', prompt);
writeFileSync('fake-claude-mcp.json', JSON.stringify(mcp));
// The bridge deletes this file after the turn, so keep a copy for the tests.
writeFileSync(
  'fake-claude-system.txt',
  get('--system-prompt-file') ? readFileSync(get('--system-prompt-file'), 'utf8') : '(none)',
);

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const session = get('--session-id') ?? get('--resume');
const agentName = prompt.includes('FAKE:legacy') ? 'Task' : 'Agent';
const allowed = (get('--allowedTools') ?? '')
  .split(',')
  .filter(Boolean)
  .map((t) => (t === 'Agent(logseq-assistant)' ? agentName : t));
out({
  type: 'system',
  subtype: 'init',
  session_id: session,
  tools: prompt.includes('FAKE:force-task')
    ? [...allowed, 'Task']
    : prompt.includes('FAKE:badtool')
      ? [...allowed, 'Bash']
      : allowed,
  mcp_servers: [{ name: 'lsq', status: 'connected' }],
  apiKeySource: prompt.includes('FAKE:apikey') ? 'ANTHROPIC_API_KEY' : 'none',
  model: get('--model'),
});
if (prompt.includes('FAKE:malformed')) {
  process.stdout.write('PRIVATE-invalid-json\n');
  out(null);
  out({ type: 'PRIVATE-metadata' });
  out({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: 'ToolSearch', input: { query: 'PRIVATE' } }] },
  });
}
if (prompt.includes('FAKE:helpers') || prompt.includes('FAKE:late-tool')) {
  for (const name of ['ToolSearch', prompt.includes('FAKE:late-tool') ? 'Bash' : 'TaskList']) {
    const id = 'PRIVATE-' + name;
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', name, id, input: { query: 'PRIVATE' } }] } });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'PRIVATE' }] } });
  }
}
if (prompt.includes('FAKE:unknown-agent')) {
  out({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', name: agentName, id: 'x', input: { subagent_type: 'PRIVATE' } }] },
  });
}
if (prompt.includes('FAKE:agents')) {
  const id = 'PRIVATE';
  out({
    type: 'assistant',
    message: {
      content: [
        { type: 'tool_use', name: agentName, id, input: { subagent_type: 'logseq-assistant', prompt: 'PRIVATE' } },
      ],
    },
  });
  out({
    type: 'stream_event',
    parent_tool_use_id: id,
    event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'PRIVATE' } },
  });
  out({ type: 'assistant', parent_tool_use_id: id, message: { content: [{ type: 'text', text: 'PRIVATE' }] } });
  out({
    type: 'assistant',
    parent_tool_use_id: id,
    message: {
      content: [
        {
          type: 'tool_use',
          name: prompt.includes('FAKE:outside') ? 'WebSearch' : 'mcp__lsq__get_page',
          input: { query: 'PRIVATE' },
        },
      ],
    },
  });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'PRIVATE' }] } });
}
if (prompt.includes('FAKE:hangtext')) {
  process.stdout.write(
    JSON.stringify({
      type: 'stream_event',
      event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'A part of a reply' } },
    }) + '\n',
  );
  await new Promise((r) => setTimeout(r, 10_000));
}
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
  await rpc(
    'initialize',
    { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake', version: '0' } },
    1,
  );
  await rpc('notifications/initialized', {});
  const list = await rpc('tools/list', {}, 2);
  if (prompt.includes('FAKE:local')) {
    const action = (name, text) => rpc('tools/call', { name, arguments: { text } }, 6);
    await action('PushNotification', 'Ready for review');
    await action('Artifact', 'Local document');
    await action('ReportFindings', 'Finding summary');
  }
  const call = await rpc('tools/call', { name: 'get_page', arguments: { title: 'AI Test' } }, 3);
  text += ` tools=${list.result.tools.length} page=${JSON.stringify(call.result.content[0].text)}`;
}
if (prompt.includes('FAKE:write')) {
  // Like a real model: propose a write and report what the tool answered (Applied / rejected).
  const r = await fetch(mcp.url, {
    method: 'POST',
    headers: { ...mcp.headers, 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'insert_blocks', arguments: { page: 'AI Test', markdown: '- Written by AI\n  - with a child' } },
    }),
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
  const edits = [
    'a558ac4e-ae05-43f3-af22-f167c5f56975',
    '54f76cdd-307a-436e-9716-f129841c97e6',
    '05c4b96b-5012-4826-a902-693efb290e0d',
  ].map((uuid, i) => ({ uuid, content: `edited ${i}` }));
  text += ` edit=${JSON.stringify(await call('update_blocks', { edits }, 32))}`;
}
if (prompt.includes('FAKE:error')) {
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'boom', session_id: session });
  process.exit(1);
}
if (prompt.includes('FAKE:web')) {
  // claude's built-in WebSearch, as stream-json reports it. Only possible if --tools turned it on.
  if (!get('--tools').split(',').includes('WebSearch')) {
    text += ' web=unavailable';
  } else {
    out({
      type: 'assistant',
      message: {
        content: [{ type: 'tool_use', id: 'toolu_web1', name: 'WebSearch', input: { query: 'latest Logseq release' } }],
      },
    });
    out({
      type: 'user',
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'toolu_web1',
            content: 'Logseq 2.0.2 https://github.com/logseq/logseq/releases',
          },
        ],
      },
    });
    text += ' web=searched';
  }
}
if (prompt.includes('FAKE:split')) {
  // Like real claude: a text block, a tool call, then a new message with another text block.
  const delta = (t) =>
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } } });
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
if (prompt.includes('FAKE:retry')) {
  // As claude 2.1.317 reports a retry: two quick ones while overloaded, then a stalled API.
  out({
    type: 'system',
    subtype: 'api_retry',
    attempt: 1,
    max_retries: 10,
    retry_delay_ms: 1000,
    error_status: 529,
    error: 'overloaded',
  });
  out({
    type: 'system',
    subtype: 'api_retry',
    attempt: 2,
    max_retries: 10,
    retry_delay_ms: 2000,
    error_status: 529,
    error: 'overloaded',
  });
  out({
    type: 'system',
    subtype: 'api_retry',
    attempt: 1,
    max_retries: 1,
    retry_delay_ms: 0,
    error_status: null,
    error: 'unknown',
    no_response: { waited_ms: 181000, retry_wait_ms: 599000 },
  });
}
if (prompt.includes('FAKE:limit')) {
  // As real claude reports it: the plan's windows, and credits that have run out.
  out({
    type: 'system',
    subtype: 'notification',
    key: 'fast-mode-overage-rejected',
    text: 'Fast mode disabled · Out of usage credits',
  });
  out({
    type: 'rate_limit_event',
    rate_limit_info: {
      status: 'allowed_warning',
      resetsAt: 1793842200,
      rateLimitType: 'five_hour',
      utilization: 0.93,
      overageStatus: 'rejected',
      overageDisabledReason: 'out_of_credits',
      unifiedWindows: {
        five_hour: { utilization: 0.93, resetsAt: 1793842200, status: 'allowed_warning' },
        seven_day: { utilization: 0.82, resetsAt: 1794157200, status: 'allowed_warning' },
      },
    },
  });
}
// FAKE:context: one API call's usage, as real claude reports it, and the window in modelUsage.
const reportsContext = prompt.includes('FAKE:context');
if (reportsContext) {
  out({
    type: 'assistant',
    message: {
      model: 'claude-sonnet-5-5',
      content: [],
      usage: { input_tokens: 2, cache_read_input_tokens: 9119, cache_creation_input_tokens: 719, output_tokens: 61 },
    },
  });
}
for (const piece of text.match(/[\s\S]{1,20}/g)) {
  out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: piece } } });
}
out({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: text,
  session_id: session,
  usage: { input_tokens: 10, output_tokens: 5, ...(prompt.includes('FAKE:fast') ? { speed: 'fast' } : {}) },
  ...(reportsContext
    ? { modelUsage: { 'claude-haiku-5-5': { contextWindow: 200000 }, 'claude-sonnet-5-5': { contextWindow: 1000000 } } }
    : {}),
});
