import type { CodexItem } from './types.ts';

// Wire names from openai/codex, codex-rs/exec/src/exec_events.rs.
// Keep aliases and provider-specific extensions separate from execution policy.
const kinds = new Map<string, string>([
  ['agent_message', 'text'],
  ['reasoning', 'reasoning'],
  ['function_call_output', 'info'],
  ['todo_list', 'info'],
  ['error', 'info'],
  ['web_search', 'web'],
  ['webSearch', 'web'],
  ['mcp_tool_call', 'mcp'],
  ['command_execution', 'command'],
  ['file_change', 'file'],
  ['hook_prompt', 'hook'],
  ['sub_agent_activity', 'agent'],
  ['collab_tool_call', 'agent'],
  ['image_generation', 'image'],
  ['image_generation_call', 'image'],
]);

// Native helpers from codex-rs/core/src/tools/handlers/{plan_spec,get_context_remaining_spec,current_time}.rs.
// These only update the turn plan or read turn metadata.
export const CODEX_HELPERS = ['update_plan', 'get_context_remaining', 'clock.curr_time'] as const;
export const AGENT_ACTIONS = new Map<string, string>([
  ['list_agent_models', 'List subagent models'],
  ['spawn_agent', 'Start subagent'],
  ['send_input', 'Message subagent'],
  ['send_message', 'Message subagent'],
  ['wait', 'Wait for subagents'],
  ['wait_agent', 'Wait for subagents'],
  ['close_agent', 'Close subagent'],
  ['followup_task', 'Ask subagent to continue'],
  ['interrupt_agent', 'Interrupt subagent'],
  ['list_agents', 'List subagents'],
]);
// Names differ between namespaced and flat CLI builds. Never strip arbitrary namespaces.
export const CHAT_ACTIONS = new Map<string, string>([
  ['request_user_input', 'Ask for input'],
  ['request_user_input_async', 'Ask for input'],
  ['message_user.request_user_input', 'Ask for input'],
  ['message_user.request_user_input_async', 'Ask for input'],
  ['send_message_to_user_async', 'Send chat update'],
  ['message_user.send_message_to_user_async', 'Send chat update'],
  ['new_context', 'Start new context'],
  ['new_context_window', 'Start new context'],
  ['sleep', 'Wait'],
  ['clock.sleep', 'Wait'],
]);
const namedTools = new Map<string, string>([
  ['tool_search', 'discovery'],
  ...Array.from(CHAT_ACTIONS.keys(), (name) => [name, 'chat'] as const),
  ...Array.from(AGENT_ACTIONS.keys(), (name) => [name, 'agent'] as const),
  ...CODEX_HELPERS.map((name) => [name, 'info'] as const),
  ['web_search', 'web'],
  ['exec', 'wrapper'],
  ['image_gen', 'image'],
  ['image_generation', 'image'],
]);

export function namedToolKind(name: string): string {
  return namedTools.get(name) ?? 'unknown';
}

export function codexItemKind(item: CodexItem): string {
  if (item.type !== 'tool_call') return typeof item.type === 'string' ? (kinds.get(item.type) ?? 'unknown') : 'unknown';
  // Only accept the documented name-only tool event. Never infer permission from its arguments.
  if (!Object.keys(item).every((key) => ['id', 'type', 'tool'].includes(key))) return 'unknown';
  if (typeof item.id !== 'string' || !item.id.trim() || typeof item.tool !== 'string') return 'unknown';

  return namedToolKind(item.tool);
}
