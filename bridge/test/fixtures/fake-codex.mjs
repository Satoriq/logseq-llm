#!/usr/bin/env node
// Test stand-in for `codex exec --json`: records the constrained command/env/prompt, emits the
// documented JSONL lifecycle, and calls the bridge's MCP endpoint when asked.
import { readFileSync, writeFileSync } from 'node:fs';

const argv = process.argv.slice(2);
if (argv.includes('--version')) {
  process.stdout.write('codex-cli fake\n');
  process.exit(0);
}
if (argv[0] === 'debug' && argv[1] === 'models' && argv.includes('--bundled')) {
  process.stdout.write(JSON.stringify({ models: [
    { slug: 'gpt-6-luna', display_name: 'GPT-6 Luna', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }, { effort: 'max' }] },
    { slug: 'gpt-5.5', display_name: 'GPT-5.5', visibility: 'list', supported_reasoning_levels: [{ effort: 'none' }, { effort: 'low' }, { effort: 'high' }, { effort: 'ultra' }] },
    { slug: 'hidden-model', display_name: 'Hidden', visibility: 'hidden', supported_reasoning_levels: [{ effort: 'high' }] },
  ] }));
  process.exit(0);
}

const configs = [];
for (let i = 0; i < argv.length; i++) if (argv[i] === '-c' || argv[i] === '--config') configs.push(argv[i + 1] ?? '');
const config = (prefix) => configs.find((v) => v.startsWith(prefix))?.slice(prefix.length);
const parseTomlString = (value) => value ? JSON.parse(value) : undefined;
const url = parseTomlString(config('mcp_servers.lsq.url='));
const tools = JSON.parse(config('mcp_servers.lsq.enabled_tools=') ?? '[]');
const prompt = readFileSync(0, 'utf8');
writeFileSync('fake-codex-argv.json', JSON.stringify(argv));
writeFileSync('fake-codex-env.json', JSON.stringify(Object.keys(process.env)));
writeFileSync('fake-codex-prompt.txt', prompt);
writeFileSync('fake-codex-mcp.json', JSON.stringify({ url, tools, token: process.env.LOGSEQ_AI_MCP_TOKEN }));

const out = (event) => process.stdout.write(JSON.stringify(event) + '\n');
const item = (id, type, extra = {}) => ({ id, type, ...extra });
out({ type: 'thread.started', thread_id: 'fake-thread' });
out({ type: 'turn.started' });

if (prompt.includes('FAKE:badtool')) {
  out({ type: 'item.started', item: item('cmd-1', 'command_execution', { command: 'cat ~/.ssh/id_ed25519' }) });
  await new Promise((resolve) => setTimeout(resolve, 10_000)); // The bridge should end us first.
}
if (prompt.includes('FAKE:hang')) await new Promise((resolve) => setTimeout(resolve, 10_000));
if (prompt.includes('FAKE:error')) {
  out({ type: 'turn.failed', error: { message: 'boom' } });
  process.exit(1);
}

const message = item('msg-1', 'agent_message', { text: '' });
out({ type: 'item.started', item: message });
if (prompt.includes('FAKE:thinking')) {
  out({ type: 'item.updated', item: item('think-1', 'reasoning', { text: 'I will inspect the page.' }) });
}
if (prompt.includes('FAKE:web')) {
  out({ type: 'item.started', item: item('web-1', 'web_search', { query: 'Logseq news', status: 'in_progress' }) });
  out({ type: 'item.completed', item: item('web-1', 'web_search', { query: 'Logseq news', status: 'completed' }) });
}
let text = 'Hello from fake Codex.';
if (prompt.includes('FAKE:tool')) {
  out({ type: 'item.started', item: item('mcp-1', 'mcp_tool_call', { server: 'lsq', tool: 'get_page', status: 'in_progress' }) });
  const rpc = async (method, params, id) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${process.env.LOGSEQ_AI_MCP_TOKEN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', ...(id === undefined ? {} : { id }), method, params }),
    });
    return response.status === 202 ? null : response.json();
  };
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-codex', version: '0' } }, 1);
  await rpc('notifications/initialized', {}, undefined);
  const list = await rpc('tools/list', {}, 2);
  const call = await rpc('tools/call', { name: 'get_page', arguments: { title: 'AI Test' } }, 3);
  out({ type: 'item.completed', item: item('mcp-1', 'mcp_tool_call', { server: 'lsq', tool: 'get_page', status: 'completed' }) });
  text += ` tools=${list.result.tools.length} page=${JSON.stringify(call.result.content[0].text)}`;
}
out({ type: 'item.updated', item: item('msg-1', 'agent_message', { text }) });
out({ type: 'item.completed', item: item('msg-1', 'agent_message', { text }) });
out({ type: 'turn.completed', usage: { input_tokens: 10, cached_input_tokens: 2, output_tokens: 5 } });
