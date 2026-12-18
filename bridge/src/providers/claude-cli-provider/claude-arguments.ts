import { DELEGATE_PROMPT } from '../subagents.ts';
import { CLAUDE_BLOCKED_TOOLS, deniedCapability } from '../../../../core/src/contracts/capability-policy.ts';
import { anthropicBlock } from '../anthropic-block.ts';
import type { ImageAttachment, PdfAttachment } from '../../chats/chat-store/index.ts';
import { CONSULT_PROMPT } from '../consultation-prompt.ts';
import type { ClaudeArgsOptions } from './types.ts';

export const DELEGATE = 'logseq-assistant';

/** Launch and event validation share the turn's explicit allowlist. No recursive Agent tool. */
export function delegateTools(allowed: ReadonlySet<string>): string[] {
  if (!allowed.has('Agent')) return [];

  return [...allowed].filter((name) => name.startsWith('mcp__lsq__') || HELPER_LABELS.has(name) || name === WEB_TOOL);
}

function delegateDefinition(allowed: string[]): string {
  return JSON.stringify({
    [DELEGATE]: {
      description: 'Handle a delegated task with the current chat’s Bridge permissions and web settings.',
      prompt: DELEGATE_PROMPT,
      tools: delegateTools(new Set(allowed)),
      model: 'inherit',
    },
  });
}

// Explicit built-ins only. ToolSearch can load deferred definitions, never grant permissions.
export const DISCOVERY = { ToolSearch: 'Find available tools', WaitForMcpServers: 'Wait for Logseq tools' };
const TASKS = {
  TaskStop: 'Stop background task',
  TaskCreate: 'Create session task',
  TaskGet: 'Check session task',
  TaskList: 'List session tasks',
  TaskUpdate: 'Update session task',
  TodoWrite: 'Update session checklist',
};
const MESSAGING = { SendMessage: 'Message agent', ListAgents: 'List available agents' };
export const HELPER_LABELS = new Map(
  Object.entries({ ...DISCOVERY, ...TASKS, ...MESSAGING, WebFetch: 'Fetch web page' }),
);
export function claudeHelpers(worker: boolean, subagents: boolean): string[] {
  return worker
    ? Object.keys(DISCOVERY)
    : [...Object.keys(DISCOVERY), ...Object.keys(TASKS), ...(subagents ? Object.keys(MESSAGING) : [])];
}

export const WEB_TOOL = 'WebSearch';

/** The one model here with a fast mode. */
const FAST_MODEL = 'opus';

/** The exact argv (no shell). Exported for tests and for `docs`. */
export function claudeArgs(options: ClaudeArgsOptions): string[] {
  if (options.allowedTools.some(deniedCapability)) throw new Error('Restricted tool in Claude launch configuration');
  return [
    '-p',
    '--verbose',
    '--input-format',
    options.inputFormat ?? 'text',
    '--output-format',
    'stream-json',
    '--include-partial-messages',
    ...(options.restricted ? ['--restricted'] : []),
    ...(options.subagents ? ['--agents', delegateDefinition(options.allowedTools)] : []),
    '--tools',
    [
      options.subagents && 'Agent',
      ...options.allowedTools.filter((name) => HELPER_LABELS.has(name)),
      options.web && WEB_TOOL,
    ]
      .filter(Boolean)
      .join(','),
    '--disallowedTools',
    CLAUDE_BLOCKED_TOOLS.join(','),
    '--strict-mcp-config',
    '--mcp-config',
    options.mcpConfigPath,
    '--allowedTools',
    options.allowedTools.map((name) => (name === 'Agent' ? `Agent(${DELEGATE})` : name)).join(','),
    '--permission-mode',
    'dontAsk',
    '--permission-prompts',
    'none',
    '--disable-slash-commands',
    '--system-prompt-file',
    options.systemPromptFile,
    // Otherwise claude keeps a chat's first system prompt for good, and edited instructions would never arrive.
    '--system-prompt-snapshot',
    'off',
    '--model',
    options.model,
    ...chosenArguments(options),
    ...(options.resume ? ['--resume', options.sessionId] : ['--session-id', options.sessionId]),
  ];
}

/** Flags for what the user picked. Without a choice claude uses its own default. */
function chosenArguments(options: ClaudeArgsOptions): string[] {
  const { model, effort, fallback, compact } = options;
  const settings = cliSettings(options);
  return [
    ...(effort !== 'auto' ? ['--effort', effort] : []),
    ...(fallback && fallback !== model ? ['--fallback-model', fallback] : []),
    ...(compact ? ['--autocompact', compact] : []),
    ...(Object.keys(settings).length > 0 ? ['--settings', JSON.stringify(settings)] : []),
  ];
}

function cliSettings({ fast, model, sandbox }: ClaudeArgsOptions): Record<string, unknown> {
  return {
    ...(fast && model === FAST_MODEL ? { fastMode: true } : {}),
    ...(sandbox?.enabled ? { sandbox } : {}),
  };
}

/**
 * One locked-down call that compresses a chat's Claude session: `claude -p --resume <session>`
 * with the fixed input "/compact". No tools and no MCP servers. Slash commands stay on only for
 * this call (the turn's --disable-slash-commands makes claude answer "/compact isn't available"),
 * and the input is never your text, so nothing else can run. Verified with claude 2.1.317.
 */
export function claudeCompactArgs(options: { sessionId: string; model: string; restricted?: boolean }): string[] {
  return [
    '-p',
    '--verbose',
    '--input-format',
    'text',
    '--output-format',
    'stream-json',
    ...(options.restricted ? ['--restricted'] : []),
    '--tools',
    '',
    '--disallowedTools',
    CLAUDE_BLOCKED_TOOLS.join(','),
    '--strict-mcp-config',
    '--permission-mode',
    'dontAsk',
    '--permission-prompts',
    'none',
    '--model',
    options.model,
    '--resume',
    options.sessionId,
  ];
}

export const COMPACT_INPUT = '/compact';

// Keep binary attachments on structured stdin, out of command arguments and temporary files.
export function claudeInput(userPrompt: string, media: readonly (ImageAttachment | PdfAttachment)[]): string {
  if (media.length === 0) return userPrompt;

  return `${JSON.stringify({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'text', text: userPrompt }, ...media.map(anthropicBlock)],
    },
    parent_tool_use_id: null,
  })}\n`;
}

/** One question, nothing else: no tools at all, no MCP servers, and no session kept. */
export function consultArgs(options: { model: string; restricted: boolean }): string[] {
  return [
    '-p',
    '--verbose',
    '--input-format',
    'text',
    '--output-format',
    'stream-json',
    ...(options.restricted ? ['--restricted'] : []),
    '--tools',
    '',
    '--disallowedTools',
    CLAUDE_BLOCKED_TOOLS.join(','),
    '--strict-mcp-config',
    '--permission-mode',
    'dontAsk',
    '--permission-prompts',
    'none',
    '--disable-slash-commands',
    '--no-session-persistence',
    '--system-prompt',
    CONSULT_PROMPT,
    '--model',
    options.model,
  ];
}
