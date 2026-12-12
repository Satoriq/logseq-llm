import { ToolRunner as SharedToolRunner } from '../../../../core/src/tools/tool-runner.ts';
import { GraphError } from '../../graph/graph-reader/index.ts';
import { log } from '../../observability/bridge-logger/index.ts';
import { clientLabel } from '../../mcp/client-connections/index.ts';
import type { ToolRunnerOptions } from './types.ts';

export type { LocalTool, ToolCaller, ToolResult } from './types.ts';
export { modeAllows } from '../../../../core/src/tools/tool-runner.ts';

/**
 * Bridge adapter for the browser-safe runner. It preserves Bridge-specific error
 * classification, logging and connected-app labels without pulling Node code into core.
 */
export class ToolRunner extends SharedToolRunner {
  constructor(options: ToolRunnerOptions) {
    super({
      ...options,
      clientLabel: options.clientLabel ?? clientLabel,
      isExpectedError: options.isExpectedError ?? ((error): error is Error => error instanceof GraphError),
      reportUnexpected: options.reportUnexpected ?? ((_error, toolName) => log.error('tool failed', { tool: toolName })),
    });
  }
}
