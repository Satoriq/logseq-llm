// Wire codes belong to Logseq AI. Keep presentation independent of provider wording.
export const WARNING_POLICY = {
  'chat.notification': 'popup',
  'graph.timeout': 'warning',
  'graph.retry': 'warning',
  'context.graph_read': 'transcript',
  'context.processing': 'transcript',
  'context.zero_budget': 'content',
  'context.truncated': 'content',
  'context.window': 'content',
  'memory.truncated': 'content',
  'reply.truncated': 'content',
  'provider.retry': 'warning',
  'resource.pressure': 'warning',
  'provider.timeout': 'warning',
  'provider.filter': 'transcript',
} as const;

export type WarningCode = keyof typeof WARNING_POLICY;

export function readWarningCode(value: unknown): WarningCode | undefined {
  return typeof value === 'string' && Object.hasOwn(WARNING_POLICY, value) ? (value as WarningCode) : undefined;
}
