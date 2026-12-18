import type { EventCategory, ProviderEventClass } from './provider-event-types.ts';

// CLI reports never grant a capability. The launch configuration and per-turn
// MCP allowlist remain authoritative even if the reporting stream is damaged.
export function eventAction(kind: ProviderEventClass) {
  switch (kind) {
    case 'allowed':
      return 'process';
    case 'malformed':
    case 'unknown_informational':
      return 'skip';
    case 'unknown_executable':
    case 'prohibited':
      return 'stop';
  }
}

// Only deliberate --image attachments may introduce local images into Codex.
export const CODEX_DISABLED_FEATURES = ['shell_tool', 'view_image', 'browser_use', 'computer_use'] as const;

const claudeFileTools = ['Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep', 'NotebookEdit'];
const claudeCommandTools = ['Bash', 'PowerShell'];
export const CLAUDE_BLOCKED_TOOLS = [...claudeCommandTools, ...claudeFileTools] as const;
const filesystem = new Set([...claudeFileTools, 'apply_patch', 'view_image', 'file_change']);
const commands = new Set([
  ...claudeCommandTools,
  'exec_command',
  'shell',
  'shell_command',
  'command_execution',
  'write_stdin',
]);

export function deniedCapability(name: unknown): EventCategory | undefined {
  if (typeof name !== 'string') return;
  if (filesystem.has(name)) return 'file';
  if (commands.has(name)) return 'command';
}
