import type { AutoApprove } from '../contracts/plugin-contracts';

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
export function toggleChatAuto(auto: AutoApprove | undefined, global: AutoApprove, key: keyof AutoApprove): AutoApprove | undefined {
  const now = effectiveAuto(auto, global);
  const next = { ...now, [key]: !now[key] };
  return sameAutoApprove(next, global) ? undefined : next;
}
