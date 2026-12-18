import type { Tab } from '../../workspace/tab-layout/index.ts';
import type { Transcript } from './transcript.ts';
import type { ViewServices } from './types.ts';
import { CHAT_VIEW_TEXT } from './chat-view-constants.ts';

export async function saveChat(
  bridge: ViewServices['bridge'],
  chatId: Tab['chatId'],
  transcript: Transcript,
): Promise<void> {
  if (!bridge || !chatId) return;

  try {
    const { messages } = await bridge.saveChat(chatId);
    if (messages === 0) transcript.addNotice(CHAT_VIEW_TEXT.nothingToSave);
  } catch (error) {
    transcript.addError(CHAT_VIEW_TEXT.saveFailed((error as Error).message));
  }

  transcript.scrollToEnd();
}
