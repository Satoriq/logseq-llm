/**
 * Browser-safe tool grammar and runner. This is deliberately unconstructed:
 * plugin entry supplies no graph tools, review UI, audit sink, or model loop.
 */
export { ToolRunner, modeAllows } from '../../../../core/src/tools/tool-runner.ts';
export type {
  LocalTool,
  ToolApprovalPort,
  ToolCaller,
  ToolEventSink,
  ToolResult,
  ToolRunnerOptions,
} from '../../../../core/src/tools/tool-runner.ts';
export { ToolInputError, argBool, argInt, argString } from '../../../../core/src/tools/tool-contracts.ts';
export type {
  ToolApproveFn,
  ToolAutoApprove,
  ToolContext,
  ToolDef,
  ToolImage,
  ToolKind,
  ToolOutput,
  ToolTurnMode,
} from '../../../../core/src/contracts/tool.ts';
