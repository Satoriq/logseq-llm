import type { RequestLabelInput } from './types.ts';

export type { RequestLabelInput } from './types.ts';

/** Brief panel label for a queued request, including deliberately attached files. */
export function requestLabel(input: RequestLabelInput): string {
  const attachmentLabels =
    input.attachments?.map((attachment) => `[${attachment.type === 'image' ? 'image' : 'file'}: ${attachment.name}]`) ??
    [];
  return [input.display ?? input.text, ...attachmentLabels].filter((part) => part.trim() !== '').join(' ');
}
