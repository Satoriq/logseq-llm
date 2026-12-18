import type { BridgeEvent, ChatMeta } from '../../contracts/plugin-contracts.ts';
import { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import type { Tab } from '../../workspace/tab-layout/index.ts';
import { isPanelCommand } from './event-handlers.ts';

export function eventDestination(event: BridgeEvent, visible: boolean): 'command' | 'attention' | 'feed' {
  if (isPanelCommand(event)) return 'command';
  if (!visible && event.type === BRIDGE_EVENT.approvalRequest && event.data.auto !== true) return 'attention';

  return 'feed';
}

export function visibilityAction(state: {
  visible: boolean;
  busy: boolean;
  chatId: Tab['chatId'];
  streamOpen: boolean;
}): 'keep' | 'release' | 'load' | 'resume' | 'scroll' {
  if (!state.visible) return state.busy ? 'keep' : 'release';
  if (!state.chatId) return 'load';

  return state.streamOpen ? 'scroll' : 'resume';
}

export function restoredChoices(tab: Tab, { provider, model, effort, options }: ChatMeta): Partial<Tab> | null {
  if (tab.provider || !provider) {
    return !tab.options && options?.instructions ? { options: { instructions: options.instructions } } : null;
  }

  return { provider, ...(model && { model }), ...(effort && { effort }), ...(options && { options }) };
}

export function shareSubject(chatId: Tab['chatId'], providerId: string) {
  return chatId && providerId ? { chatId, providerId } : null;
}
