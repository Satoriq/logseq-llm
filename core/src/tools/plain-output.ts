import type { ToolOutput } from '../contracts/tool.ts';

/** A tool result with no graph hits or withheld blocks. */
export function plainOutput(text: string): ToolOutput {
  return { text, sentUuids: [], hiddenCount: 0 };
}
