import type { ChatAttachment } from '../chat-store/index.ts';

/** The fields needed to make a short queued-turn label. */
export type RequestLabelInput = {
  text: string;
  attachments?: ChatAttachment[];
  display?: string;
};
