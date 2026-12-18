import {
  NATIVE_CHAT_MAX_PROMPT_TOKENS,
  NATIVE_CHAT_MAX_IMAGES,
  NATIVE_CHAT_IMAGE_MEDIA_TYPES,
  NATIVE_CHAT_MAX_IMAGE_CHARS,
  NATIVE_IMAGE_MAX_SIDE,
} from './native-models.ts';
import type {
  NativeChatImage,
  NativeChatMessage,
  NativeToolDefinition,
  NativeModelProgress,
} from './native-chat-types.ts';
import { nativeError } from './transformers-runtime.ts';
import type {
  ChatTemplateOptions,
  TokenizedPrompt,
  TransformersRuntime,
  RawImageLike,
} from './transformers-runtime.ts';

/** Turns a chat request into the model's own prompt: chat template, images and the length check. */

/**
 * The chat-template view of the transcript (OpenAI-style tool calls). Attached
 * images become image parts of the latest user message.
 */
export function conversation(messages: readonly NativeChatMessage[], imageCount = 0): unknown[] {
  let latestUser = -1;
  messages.forEach((message, index) => {
    if (message.role === 'user') latestUser = index;
  });
  return messages.map((message, index) => ({
    role: message.role,
    content:
      imageCount > 0 && index === latestUser
        ? [...Array.from({ length: imageCount }, () => ({ type: 'image' })), { type: 'text', text: message.content }]
        : message.content,
    ...(message.toolCalls === undefined
      ? {}
      : {
          tool_calls: message.toolCalls.map((call) => ({
            type: 'function',
            function: { name: call.function.name, arguments: call.function.arguments },
          })),
        }),
    ...(message.toolName === undefined ? {} : { name: message.toolName }),
  }));
}

/** Thinking stays off: a short local reply should not spend its budget reasoning first. */
export function templateOptions(tools: readonly NativeToolDefinition[] | undefined): ChatTemplateOptions {
  return {
    add_generation_prompt: true,
    enable_thinking: false,
    tokenize: false,
    ...(tools === undefined || tools.length === 0 ? {} : { tools: [...tools] }),
  };
}

export function inputLength(inputs: TokenizedPrompt, what: string): number {
  const dimensions = inputs.input_ids?.dims;
  const length: unknown = Array.isArray(dimensions) ? dimensions.at(-1) : undefined;
  if (!Number.isSafeInteger(length) || (length as number) < 1) throw nativeError(`${what} returned invalid input ids`);

  return length as number;
}

export function assertPromptFits(length: number, onProgress?: (progress: NativeModelProgress) => void): void {
  onProgress?.({ status: 'generation:prompt-ready', detail: `${length} input tokens` });

  if (length > NATIVE_CHAT_MAX_PROMPT_TOKENS) {
    throw nativeError(
      `chat prompt has ${length} input tokens; native WebGPU supports at most ${NATIVE_CHAT_MAX_PROMPT_TOKENS}. Start a new chat or ask a narrower question.`,
    );
  }
}

function base64Bytes(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Decodes attached images and scales each so its longest side is at most NATIVE_IMAGE_MAX_SIDE. */
export async function loadImages(
  runtime: TransformersRuntime,
  images: readonly NativeChatImage[] | undefined,
): Promise<RawImageLike[]> {
  if (!images || images.length === 0) return [];

  if (images.length > NATIVE_CHAT_MAX_IMAGES) {
    throw nativeError(`at most ${NATIVE_CHAT_MAX_IMAGES} images can be attached`);
  }

  const loaded: RawImageLike[] = [];

  for (const image of images) {
    if (
      !NATIVE_CHAT_IMAGE_MEDIA_TYPES.includes(image.mediaType) ||
      typeof image.data !== 'string' ||
      image.data.length > NATIVE_CHAT_MAX_IMAGE_CHARS
    ) {
      throw nativeError('an attached image is not a supported PNG, JPEG, WebP or GIF');
    }

    const bytes = base64Bytes(image.data);
    const raw = await runtime.RawImage.fromBlob(new Blob([bytes as BlobPart], { type: image.mediaType }));
    const scale = Math.min(1, NATIVE_IMAGE_MAX_SIDE / Math.max(raw.width, raw.height));
    loaded.push(
      scale < 1
        ? await raw.resize(Math.max(1, Math.round(raw.width * scale)), Math.max(1, Math.round(raw.height * scale)))
        : raw,
    );
  }

  return loaded;
}
