import { errorMessage } from '../../../../core/src/shared/errors.ts';
import type { ModelChoice } from '../../shared/popup-menu/index.ts';
import { CHAT_VIEW_TEXT } from './chat-view-constants.ts';
import type { ViewServices, ViewCallbacks } from './types.ts';

type Route = ReturnType<NonNullable<ViewServices['routeForProvider']>>;

export function modelAction(state: {
  route: Route | undefined;
  engine: ViewServices['engine'];
  hasChat: boolean;
  isBusy: boolean;
}): 'select' | 'move' | 'busy' | 'handoff' {
  if (!state.route || state.route === (state.engine ?? 'bridge')) return 'select';
  if (!state.hasChat) return 'move';

  return state.isBusy ? 'busy' : 'handoff';
}

export async function handOffModel(
  callbacks: Pick<ViewCallbacks, 'onHandOff'>,
  choice: ModelChoice,
  tell: (message: string) => void,
): Promise<void> {
  try {
    await callbacks.onHandOff?.(choice);
  } catch (error) {
    tell(CHAT_VIEW_TEXT.handOffFailed(errorMessage(error, CHAT_VIEW_TEXT.handOffNoAnswer)));
  }
}
