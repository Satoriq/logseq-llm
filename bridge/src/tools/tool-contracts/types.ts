import type { ToolApproveFn } from '../../../../core/src/contracts/tool.ts';

/** Legacy Bridge name for the shared approval callback. */
export type ApproveFn = ToolApproveFn;

/**
 * The portable tool vocabulary is shared with the browser engine. Bridge graph
 * tools continue to import these names from this compatibility module.
 */
export type {
  ToolAutoApprove,
  ToolContext,
  ToolDef,
  ToolImage,
  ToolKind,
  ToolOutput,
  ToolTurnMode,
} from '../../../../core/src/contracts/tool.ts';
