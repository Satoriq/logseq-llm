import { NATIVE_CHAT_MODELS } from './native-chat-models-constants.ts';
import type { NativeChatModel } from './native-chat-models-constants.ts';

/** The pinned browser-local models and the limits of one chat request. */

/** The note-search model: a pinned ONNX Community export, like the chat models. */
export const NATIVE_RAG_EMBEDDING_MODEL = {
  id: 'onnx-community/Qwen3-Embedding-0.6B-ONNX',
  revision: '36a6d64',
  dtype: 'q4f16',
} as const;

/** The small general-purpose default, kept for @ai and first-run chat. */
export const NATIVE_CHAT_MODEL = NATIVE_CHAT_MODELS[0];

export function nativeChatModel(id: string): NativeChatModel | undefined {
  return NATIVE_CHAT_MODELS.find((model) => model.id === id);
}

export const NATIVE_HUGGINGFACE_MODEL_IDS = [
  NATIVE_RAG_EMBEDDING_MODEL.id,
  ...NATIVE_CHAT_MODELS.map((model) => model.id),
] as const;

/** Transformers.js's browser Cache Storage bucket, explicitly pinned so the
 * reinstall action removes only assets the native plugin owns. */
export const NATIVE_TRANSFORMERS_CACHE_KEY = 'transformers-cache';

/** Above this, ONNX Runtime's WebGPU KV/cache allocations are unreliable in Logseq's renderer. */
export const NATIVE_CHAT_MAX_PROMPT_TOKENS = 1_536;

/**
 * New tokens per reply. Decoding grows the KV cache one token at a time, so
 * this is far cheaper than a longer prompt; Stop interrupts it at any point.
 */
export const NATIVE_CHAT_MAX_NEW_TOKENS = 512;

export const NATIVE_CHAT_MAX_IMAGES = 2;

export const NATIVE_CHAT_IMAGE_MEDIA_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

/** Base64 characters per image (about 9 MB of image data). */
export const NATIVE_CHAT_MAX_IMAGE_CHARS = 12_000_000;

/**
 * Longest image side sent to the vision encoder. Qwen merges 2x2 patches, so
 * 448 px costs at most about 200-256 prompt tokens, leaving room in the
 * 1,536-token prompt for the question and some note context.
 */
export const NATIVE_IMAGE_MAX_SIDE = 448;
