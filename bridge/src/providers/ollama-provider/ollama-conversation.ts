import { messageImages, messageText } from '../../chats/chat-store/index.ts';
import type { StoredMessage } from '../../chats/chat-store/index.ts';
import type { OllamaMessage } from './types.ts';

export const DROPPED = '[This result was dropped to fit the context. Read it again if you still need it.]';

export type ConversationParts = {
  prompt: string;
  systemPrompt: string;
  messages: readonly StoredMessage[];
};

/** The whole chat as Ollama takes it. The last message also carries the notes that go with it. */
export function buildConversation(parts: ConversationParts): OllamaMessage[] {
  const latestMessage = parts.messages.at(-1);
  return [
    { role: 'system', content: parts.systemPrompt },
    ...parts.messages.slice(0, -1).map((message): OllamaMessage => ({
      role: message.role,
      content: messageText(message),
      ...imagesOf(message),
    })),
    {
      role: 'user',
      content: parts.prompt,
      ...(latestMessage ? imagesOf(latestMessage) : {}),
    },
  ];
}

function imagesOf(message: StoredMessage): Pick<OllamaMessage, 'images'> {
  const images = messageImages(message).map((image) => image.data);
  return images.length > 0 ? { images } : {};
}

/**
 * Keeps a request inside the context, because Ollama would cut the start of the prompt without
 * saying so. Older chat goes first, then this turn's oldest tool results. `turnStart` is the
 * index of the current user message; the system prompt and everything from there stay.
 */
export function fitContext(
  conversationMessages: OllamaMessage[],
  currentTurnStartIndex: number,
  contextCharacterBudget: number,
): number {
  const conversationSize = (): number =>
    conversationMessages.reduce(
      (totalCharacters, message) => totalCharacters + message.content.length + (message.thinking?.length ?? 0),
      0,
    );
  let retainedStartIndex = currentTurnStartIndex;

  while (conversationSize() > contextCharacterBudget && retainedStartIndex > 1) {
    conversationMessages.splice(1, 1);
    retainedStartIndex -= 1;
  }

  const priorToolResultMessages = conversationMessages
    .filter((message) => message.role === 'tool' && message.content !== DROPPED)
    .slice(0, -1);

  for (const toolResultMessage of priorToolResultMessages) {
    if (conversationSize() <= contextCharacterBudget) break;

    toolResultMessage.content = DROPPED;
  }

  return retainedStartIndex;
}
