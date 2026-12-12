import { shownText } from './chat-store/index.ts';
import type { ChatMeta, StoredMessage } from './chat-store/index.ts';

export function chatPageTitle(chat: ChatMeta, when = new Date()): string {
  const day = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}-${String(when.getDate()).padStart(2, '0')}`;
  // Characters that would make a link, a tag or a namespace of the title.
  const name = chat.title.replace(/[[\]#/\\"\n\r]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return `AI chat: ${name || 'untitled'} (${day})`;
}

/** A transcript message rendered as one block on the saved Logseq page. */
export function savedMessageBlockText(message: StoredMessage): string {
  const author = message.role === 'user' ? 'You' : (message.meta?.model ?? message.meta?.provider ?? 'AI');
  return `**${author}:** ${shownText(message)}`;
}
