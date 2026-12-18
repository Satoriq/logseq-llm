import type { ToolAutoApprove } from '../../../../core/src/contracts/tool.ts';
import type { WriteToolDeps } from './types.ts';

const ADDITIONS = new Set(['insert_blocks', 'create_task', 'create_page']);
const DELETIONS = new Set(['remove_blocks', 'remove_pages']);

/** The auto-apply setting that covers a tool, or null when only a card can approve it. */
export function autoApproveCategoryOf(toolName: string): 'writes' | 'edits' | 'deletes' | null {
  if (ADDITIONS.has(toolName)) return 'writes';
  if (toolName === 'update_blocks') return 'edits';

  return DELETIONS.has(toolName) ? 'deletes' : null;
}

export function approvalPolicy(options: {
  toolName: string;
  hasWarnings: boolean;
  panel: ToolAutoApprove | null;
  mode: WriteToolDeps['autoApply'];
}): boolean | 'check-ownership' {
  const { toolName, hasWarnings, panel, mode } = options;
  const category = autoApproveCategoryOf(toolName);
  if (panel) return category !== null && panel[category] && !hasWarnings;
  if (mode === 'all') return true;
  if (hasWarnings) return false;
  if (category === 'writes') return mode === 'additions' || mode === 'own';

  return mode === 'own' ? 'check-ownership' : false;
}
