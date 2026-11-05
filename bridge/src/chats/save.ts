import type { ToolContext } from '../tools/registry.ts';
import type { GraphActions } from '../tools/write.ts';
import { audience, messageText, shownText } from './store.ts';
import type { ChatMeta, ChatStore, StoredMessage } from './store.ts';

/**
 * Saves a chat to a page, one block per message. The next save adds what's new to the same page.
 *
 * A note can be read by cloud models, so what they were never shown must not become one: a chat
 * with any part that stayed local gets #private on its page, and they can't read it.
 */

export function chatPageTitle(chat: ChatMeta, when = new Date()): string {
  const day = `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}-${String(when.getDate()).padStart(2, '0')}`;
  // Characters that would make a link, a tag or a namespace of the title.
  const name = chat.title.replace(/[[\]#/\\"\n\r]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return `AI chat: ${name || 'untitled'} (${day})`;
}

function blockText(m: StoredMessage): string {
  const who = m.role === 'user' ? 'You' : (m.meta?.model ?? m.meta?.provider ?? 'AI');
  return `**${who}:** ${shownText(m)}`;
}

/** Starts the save and returns how many messages are new. The card does the rest. */
export async function saveChat(chat: ChatMeta, store: ChatStore, actions: GraphActions, ctx: ToolContext, onDone: (err?: unknown) => void): Promise<number> {
  const all = await store.messages(chat.id);
  const from = chat.saved?.upTo ?? 0;
  const fresh = all.slice(from).filter((m) => messageText(m).trim() !== '');
  if (fresh.length === 0) return 0;
  const sentTo = audience(all);
  actions
    .saveChat(
      {
        title: chatPageTitle(chat),
        existing: chat.saved?.page ?? null,
        messages: fresh.map(blockText),
        keepLocal: all.some((m) => sentTo(m).locality !== 'cloud'),
        saved: async (page, count) => {
          if (count === 0) return;
          // Past the last one saved, so the blank messages skipped along the way aren't counted against it.
          const upTo = all.indexOf(fresh[count - 1] as StoredMessage) + 1;
          await store.update(chat.id, { saved: { page, upTo } });
        },
      },
      ctx,
    )
    .then(() => onDone(), onDone);
  return fresh.length;
}
