import type { ChatAttachment, ContextItem, QueuedTurn } from '../../contracts/plugin-contracts.ts';
import type { SendInput } from '../../transport/bridge-client/index.ts';
import { optionsForProvider } from '../chat-view-utils.ts';
import type { ModelControls } from '../model-controls/index.ts';
import { CHAT_VIEW_TEXT } from './chat-view-constants.ts';
import type { Draft } from './composer.ts';

const MAX_CHAT_TITLE_CHARS = 60;

export function hasImage(attachments: readonly ChatAttachment[]): boolean {
  return attachments.some((attachment) => attachment.type === 'image');
}

/** What a chat is called until you rename it: its first message, or the files it came with. */
export function newChatTitle({ text, attachments }: Draft): string {
  const title = text || attachments.map((attachment) => attachment.name).join(', ') || CHAT_VIEW_TEXT.newChat;
  return title.slice(0, MAX_CHAT_TITLE_CHARS);
}

export function sendInput(draft: Draft, controls: ModelControls, items: ContextItem[]): SendInput {
  const { providerId, modelId, effortLevel, chatOptions, searchesWeb } = controls;
  // Resolve inheritance only for this request so a tab never stores a snapshot of the defaults.
  const options = optionsForProvider({ ...chatOptions, auto: chatOptions.auto ?? controls.globalAuto }, providerId);
  return {
    text: draft.text,
    ...(draft.attachments.length > 0 ? { attachments: [...draft.attachments] } : {}),
    provider: providerId,
    model: modelId,
    effort: effortLevel,
    context: { items },
    ...(searchesWeb ? { web: true } : {}),
    ...(options ? { options } : {}),
  };
}

/** An accepted message as the queue shows it, until the bridge starts it. */
export function queuedTurn(id: string, { text, attachments, provider, model, effort }: SendInput): QueuedTurn {
  const files = (attachments ?? []).map(({ type, name }) => `[${type === 'image' ? 'image' : 'file'}: ${name}]`);
  return {
    id,
    queuedAt: Date.now(),
    text: text || files.join(' '),
    ...(attachments ? { attachments } : {}),
    providerId: provider,
    model,
    effort,
    contextUuids: [],
  };
}
