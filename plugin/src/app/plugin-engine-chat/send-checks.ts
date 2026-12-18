import type { ChatAttachment } from '../../contracts/plugin-contracts.ts';
import type { SendInput } from '../../transport/bridge-client/index.ts';
import { MAX_QUESTION_IMAGES, PLUGIN_ENGINE_CHAT_PROVIDER } from '../plugin-engine-chat-client-constants.ts';
import type { NativeQwenControls, QuestionImage } from './types.ts';

function imagesOf(attachments: readonly ChatAttachment[]): QuestionImage[] {
  const images = attachments.flatMap((attachment) =>
    attachment.type === 'image' ? [{ mediaType: attachment.mediaType, data: attachment.data }] : [],
  );
  if (images.length < attachments.length) throw new Error('Browser-local models accept images only, not files.');

  if (images.length > MAX_QUESTION_IMAGES) {
    throw new Error(`Attach at most ${MAX_QUESTION_IMAGES} images to a browser-local question.`);
  }

  return images;
}

/** The question's images. Throws for a message a browser-local model cannot take. */
export function checkedQuestionImages(input: SendInput, nativeQwen: NativeQwenControls | undefined): QuestionImage[] {
  if (input.provider !== PLUGIN_ENGINE_CHAT_PROVIDER) {
    throw new Error('This is a browser-local Hugging Face chat. Choose a browser-local model or start a Bridge chat.');
  }

  const images = imagesOf(input.attachments ?? []);
  const canReadImages = nativeQwen?.attachImages !== undefined && nativeQwen.readsImages?.(input.model) === true;

  if (images.length > 0 && !canReadImages) {
    throw new Error(
      'This browser-local model reads text only. Choose Qwen3.5 0.8B or Qwen3.5 2B to ask about an image.',
    );
  }

  if (input.text.trim() === '') throw new Error('Plugin engine beta needs a message');

  return images;
}
