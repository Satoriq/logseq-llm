import type { AutoApprove } from '../contracts/plugin-contracts';

export const CHAT_APPROVAL_RULES = [
  { key: 'writes', setting: 'chatAutoWrites', label: 'Approve all writes', hint: 'New blocks, tasks and pages' },
  { key: 'edits', setting: 'chatAutoEdits', label: 'Approve all edits', hint: 'Changes to existing blocks' },
  { key: 'deletes', setting: 'chatAutoDeletes', label: 'Approve all deletes', hint: 'Removing blocks and pages' },
] as const;

export type ChatApprovalSettings = Partial<Record<(typeof CHAT_APPROVAL_RULES)[number]['setting'], boolean>>;

export function chatApprovalDefaults(settings: ChatApprovalSettings): AutoApprove {
  return {
    writes: settings.chatAutoWrites === true,
    edits: settings.chatAutoEdits === true,
    deletes: settings.chatAutoDeletes === true,
  };
}

/** The chat inherits until one of its switches differs from the plugin settings. */
export function effectiveAuto(auto: AutoApprove | undefined, global: AutoApprove): AutoApprove {
  return { ...(auto ?? global) };
}

export function sameAutoApprove(left: AutoApprove, right: AutoApprove): boolean {
  return left.writes === right.writes && left.edits === right.edits && left.deletes === right.deletes;
}

/**
 * A switch begins at the plugin default. Once changed it belongs to this chat; changing it back
 * to all of the defaults restores inheritance, so later plugin-setting changes still reach it.
 */
export function toggleChatAuto(
  auto: AutoApprove | undefined,
  global: AutoApprove,
  key: keyof AutoApprove,
): AutoApprove | undefined {
  const now = effectiveAuto(auto, global);
  const toggled = { ...now, [key]: !now[key] };
  return sameAutoApprove(toggled, global) ? undefined : toggled;
}
