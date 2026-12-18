import type { ToolContext } from '../tools/tool-contracts/index.ts';
import type { GraphActions } from '../tools/graph-write-tools/index.ts';
import { audienceLookup, messageText } from './chat-store/index.ts';
import type { ChatMeta, ChatStore, StoredMessage } from './chat-store/index.ts';
import { chatPageTitle, savedMessageBlockText } from './chat-save-formatting.ts';

/**
 * Saves a chat to a page, one block per message. The next save adds what's new to the same page.
 *
 * A note can be read by cloud models, so what they were never shown must not become one: a chat
 * with any part that stayed local gets #private on its page, and they can't read it.
 */

export { chatPageTitle } from './chat-save-formatting.ts';

export type SaveChatDependencies = {
  store: ChatStore;
  actions: GraphActions;
  toolContext: ToolContext;
  onDone: (error?: unknown) => void;
};

/** Starts the save and returns how many messages are new. The card does the rest. */
export async function saveChat(
  chat: ChatMeta,
  { store, actions, toolContext, onDone }: SaveChatDependencies,
): Promise<number> {
  const chatMessages = await store.messages(chat.id);
  const firstUnsavedIndex = chat.saved?.upTo ?? 0;
  const unsavedMessages = chatMessages.slice(firstUnsavedIndex).filter((message) => messageText(message).trim() !== '');
  if (unsavedMessages.length === 0) return 0;

  const audienceForMessage = audienceLookup(chatMessages);
  actions
    .saveChat(
      {
        title: chatPageTitle(chat),
        existing: chat.saved?.page ?? null,
        messages: unsavedMessages.map(savedMessageBlockText),
        keepLocal: chatMessages.some((message) => audienceForMessage(message).locality !== 'cloud'),
        saved: async (page, savedMessageCount) => {
          if (savedMessageCount === 0) return;

          // Past the last one saved, so the blank messages skipped along the way aren't counted against it.
          const savedThroughIndex = chatMessages.indexOf(unsavedMessages[savedMessageCount - 1] as StoredMessage) + 1;
          await store.update(chat.id, { saved: { page, upTo: savedThroughIndex } });
        },
      },
      toolContext,
    )
    .then(() => onDone(), onDone);
  return unsavedMessages.length;
}
