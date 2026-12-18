import type { ImageAttachment, PdfAttachment } from '../chats/chat-store/index.ts';

/** Claude Code structured stdin and the Messages API use the same content blocks. */
export function anthropicBlock(item: ImageAttachment | PdfAttachment) {
  return {
    type: item.type === 'pdf' ? 'document' : 'image',
    source: { type: 'base64', media_type: item.type === 'pdf' ? 'application/pdf' : item.mediaType, data: item.data },
  };
}
