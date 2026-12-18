export type ProviderEventClass =
  'allowed' | 'malformed' | 'unknown_informational' | 'unknown_executable' | 'prohibited';

export type EventCategory =
  'envelope' | 'tool' | 'mcp' | 'web' | 'agent' | 'image' | 'command' | 'file' | 'wrapper' | 'content' | 'init';
