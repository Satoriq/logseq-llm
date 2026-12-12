import type { GpuProbe } from './gpu-probe.ts';
import { nativeChatModel, NATIVE_CHAT_IMAGE_MEDIA_TYPES, NATIVE_CHAT_MAX_IMAGE_CHARS, NATIVE_CHAT_MAX_IMAGES } from './native-huggingface-runtime.ts';
import type { NativeChatGeneration, NativeChatImage, NativeChatMessage, NativeModelProgress, NativeToolDefinition } from './native-huggingface-runtime.ts';
import { isLocalEmbeddingTexts } from './embedding-input.ts';

/** Streamed reply text arrives in small decoded pieces; anything larger is refused. */
export const MAX_GPU_WORKER_TEXT_CHARS = 20_000;

export type GpuWorkerRequest =
  | { id: string; type: 'probe' }
  | { id: string; type: 'prepare-rag-model' }
  | { id: string; type: 'prepare-chat-model'; model: string }
  | { id: string; type: 'reinstall-rag-model' }
  | { id: string; type: 'reinstall-chat-model'; model: string }
  | { id: string; type: 'release-chat-model' }
  | { id: string; type: 'embed-rag-batched'; texts: string[] }
  | { id: string; type: 'generate-chat'; model: string; messages: NativeChatMessage[]; tools?: NativeToolDefinition[]; images?: NativeChatImage[] }
  | { id: string; type: 'count-chat-tokens'; model: string; messages: NativeChatMessage[]; tools?: NativeToolDefinition[]; images?: NativeChatImage[] }
  /** Handled outside the serialized queue: stops the running (or a queued) generation. */
  | { id: string; type: 'interrupt-chat'; target: string };

export type GpuWorkerReply =
  | { id: string; type: 'progress'; progress: NativeModelProgress }
  | { id: string; type: 'text'; text: string }
  | { id: string; ok: true; result: GpuProbe }
  | { id: string; ok: true; result: number[][] | null }
  | { id: string; ok: true; result: number }
  | { id: string; ok: true; result: NativeChatGeneration }
  | { id: string; ok: false; error: string };

function validId(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.length <= 200;
}

function validImages(images: unknown): boolean {
  return images === undefined || (Array.isArray(images) && images.length <= NATIVE_CHAT_MAX_IMAGES && images.every((image) => image !== null && typeof image === 'object' && NATIVE_CHAT_IMAGE_MEDIA_TYPES.includes((image as NativeChatImage).mediaType) && typeof (image as NativeChatImage).data === 'string' && (image as NativeChatImage).data.length <= NATIVE_CHAT_MAX_IMAGE_CHARS && /^[A-Za-z0-9+/]+={0,2}$/u.test((image as NativeChatImage).data)));
}

function chatPayload(candidate: { model?: unknown; messages?: unknown; tools?: unknown; images?: unknown }): boolean {
  return validImages(candidate.images) && typeof candidate.model === 'string' && nativeChatModel(candidate.model) !== undefined && Array.isArray(candidate.messages) && candidate.messages.length > 0 && candidate.messages.every((message) => message !== null && typeof message === 'object') && (candidate.tools === undefined || Array.isArray(candidate.tools));
}

export function isGpuWorkerRequest(value: unknown): value is GpuWorkerRequest {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as { id?: unknown; type?: unknown; model?: unknown; texts?: unknown; messages?: unknown; tools?: unknown; target?: unknown; images?: unknown };
  if (!validId(candidate.id)) return false;
  if (candidate.type === 'probe' || candidate.type === 'prepare-rag-model' || candidate.type === 'reinstall-rag-model' || candidate.type === 'release-chat-model') return true;
  if (candidate.type === 'prepare-chat-model' || candidate.type === 'reinstall-chat-model') return typeof candidate.model === 'string' && nativeChatModel(candidate.model) !== undefined;
  if (candidate.type === 'embed-rag-batched') return isLocalEmbeddingTexts(candidate.texts);
  if (candidate.type === 'interrupt-chat') return validId(candidate.target);
  return (candidate.type === 'generate-chat' || candidate.type === 'count-chat-tokens') && chatPayload(candidate);
}

export function isGpuWorkerReply(value: unknown): value is GpuWorkerReply {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as { id?: unknown; type?: unknown; ok?: unknown; result?: unknown; error?: unknown; progress?: unknown; text?: unknown };
  if (!validId(candidate.id)) return false;
  if (candidate.type === 'progress') {
    const progress = candidate.progress as Partial<NativeModelProgress> | null;
    return progress !== null && typeof progress === 'object' && typeof progress.status === 'string' && progress.status !== '';
  }
  if (candidate.type === 'text') return typeof candidate.text === 'string' && candidate.text.length <= MAX_GPU_WORKER_TEXT_CHARS;
  if (typeof candidate.ok !== 'boolean') return false;
  return candidate.ok ? Object.hasOwn(candidate, 'result') : typeof candidate.error === 'string' && candidate.error.trim() !== '' && candidate.error.length <= 1000;
}
