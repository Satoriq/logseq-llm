import type { Provider } from '../../providers/provider-types.ts';
import { audienceLookup, transcriptFor } from '../chat-store/index.ts';
import type { ChatStore } from '../chat-store/index.ts';

export type ShareState = { ask: boolean; unseen: number; local: boolean };

/** What a provider can't see of this chat. `ask` is true if some of that is new since you last decided. */
export async function chatShareState(store: ChatStore, chatId: string, provider: Provider): Promise<ShareState> {
  const chat = await store.get(chatId);
  const share = chat?.shares?.[provider.id];
  const messages = await store.messages(chatId);
  const visible = new Set(transcriptFor(messages, provider, share?.upTo));
  const hidden = messages.filter((message) => !visible.has(message));
  const audienceForMessage = audienceLookup(messages);
  return {
    ask: messages.slice(share?.asked ?? 0).some((message) => !visible.has(message)),
    unseen: hidden.length,
    local: hidden.some((message) => audienceForMessage(message).locality !== 'cloud'),
  };
}
