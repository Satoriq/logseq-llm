import type { ChatState } from '../contracts/plugin-contracts.ts';

export type HandOffMessage = { role: 'user' | 'assistant'; text: string };

/**
 * What a chat carries to the other engine: the words of each message, in
 * order. Tool calls, tool results and attachments stay behind: they belong to
 * the engine that ran them, and images are never kept between turns anyway.
 */
export function handOffMessages(state: Pick<ChatState, 'messages'>): HandOffMessage[] {
  return state.messages
    .map((message) => ({
      role: message.role,
      text: message.parts.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n\n'),
    }))
    .filter((message) => message.text.trim() !== '');
}
