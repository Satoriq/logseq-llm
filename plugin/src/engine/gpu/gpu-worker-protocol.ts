import type { GpuProbe } from './gpu-probe.ts';
import {
  nativeChatModel,
  NATIVE_CHAT_IMAGE_MEDIA_TYPES,
  NATIVE_CHAT_MAX_IMAGE_CHARS,
  NATIVE_CHAT_MAX_IMAGES,
} from './native-huggingface-runtime.ts';
import type {
  NativeChatGeneration,
  NativeChatImage,
  NativeChatMessage,
  NativeModelProgress,
  NativeToolDefinition,
} from './native-huggingface-runtime.ts';
import { isRecord } from '../../../../core/src/shared/guards.ts';
import { isLocalEmbeddingTexts } from './embedding-input.ts';
import { MAX_SPEECH_SAMPLES, MIN_SPEECH_SAMPLES } from '../speech/speech-constants.ts';
import { nativeSpeechModel } from '../speech/speech-models.ts';

const BASE64_DATA = /^[A-Za-z0-9+/]+={0,2}$/u;

const MAX_REQUEST_ID_CHARS = 200;
export const MAX_WORKER_ERROR_CHARS = 1_000;

/** Streamed reply text arrives in small decoded pieces; anything larger is refused. */
export const MAX_GPU_WORKER_TEXT_CHARS = 20_000;
/** A transcript of the longest dictation fits easily; anything larger is refused. */
export const MAX_SPEECH_TRANSCRIPT_CHARS = 50_000;

export type GpuWorkerRequest =
  | { id: string; type: 'probe' }
  | { id: string; type: 'prepare-rag-model' }
  | { id: string; type: 'prepare-chat-model'; model: string }
  | { id: string; type: 'reinstall-rag-model' }
  | { id: string; type: 'reinstall-chat-model'; model: string }
  | { id: string; type: 'release-chat-model' }
  | { id: string; type: 'embed-rag-batched'; texts: string[] }
  /** `model` is a voice model's id (speech-models.ts). */
  | { id: string; type: 'prepare-speech-model'; model: string }
  /** Answers true when the worker is left holding no model at all. */
  | { id: string; type: 'release-speech-model' }
  /** 16 kHz mono samples of one dictation. */
  | { id: string; type: 'transcribe-speech'; model: string; samples: Float32Array }
  | {
      id: string;
      type: 'generate-chat';
      model: string;
      messages: NativeChatMessage[];
      tools?: NativeToolDefinition[];
      images?: NativeChatImage[];
    }
  | {
      id: string;
      type: 'count-chat-tokens';
      model: string;
      messages: NativeChatMessage[];
      tools?: NativeToolDefinition[];
      images?: NativeChatImage[];
    }
  /** Handled outside the serialized queue: stops the running (or a queued) generation. */
  | { id: string; type: 'interrupt-chat'; target: string };

export type GpuWorkerResult = GpuProbe | number[][] | number | string | boolean | NativeChatGeneration | null;

export type GpuWorkerReply =
  | { id: string; type: 'progress'; progress: NativeModelProgress }
  | { id: string; type: 'text'; text: string }
  | { id: string; ok: true; result: GpuWorkerResult }
  | { id: string; ok: false; error: string };

function validId(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && value.length <= MAX_REQUEST_ID_CHARS;
}

function validImages(images: unknown): boolean {
  return (
    images === undefined ||
    (Array.isArray(images) &&
      images.length <= NATIVE_CHAT_MAX_IMAGES &&
      images.every(
        (image) =>
          image !== null &&
          typeof image === 'object' &&
          NATIVE_CHAT_IMAGE_MEDIA_TYPES.includes((image as NativeChatImage).mediaType) &&
          typeof (image as NativeChatImage).data === 'string' &&
          (image as NativeChatImage).data.length <= NATIVE_CHAT_MAX_IMAGE_CHARS &&
          BASE64_DATA.test((image as NativeChatImage).data),
      ))
  );
}

export function isSpeechSamples(value: unknown): value is Float32Array {
  return value instanceof Float32Array && value.length >= MIN_SPEECH_SAMPLES && value.length <= MAX_SPEECH_SAMPLES;
}

function isSpeechModelId(value: unknown): boolean {
  return typeof value === 'string' && nativeSpeechModel(value) !== undefined;
}

function isChatModelId(value: unknown): boolean {
  return typeof value === 'string' && nativeChatModel(value) !== undefined;
}

type RequestFields = Record<string, unknown>;

function hasChatPayload(request: RequestFields): boolean {
  return (
    validImages(request.images) &&
    isChatModelId(request.model) &&
    Array.isArray(request.messages) &&
    request.messages.length > 0 &&
    request.messages.every((message) => message !== null && typeof message === 'object') &&
    (request.tools === undefined || Array.isArray(request.tools))
  );
}

/** What each request type must carry besides its id. A type missing here is refused. */
const REQUEST_CHECKS = new Map<unknown, (request: RequestFields) => boolean>(
  Object.entries({
    probe: () => true,
    'prepare-rag-model': () => true,
    'reinstall-rag-model': () => true,
    'release-chat-model': () => true,
    'release-speech-model': () => true,
    'prepare-speech-model': (request) => isSpeechModelId(request.model),
    'transcribe-speech': (request) => isSpeechModelId(request.model) && isSpeechSamples(request.samples),
    'prepare-chat-model': (request) => isChatModelId(request.model),
    'reinstall-chat-model': (request) => isChatModelId(request.model),
    'embed-rag-batched': (request) => isLocalEmbeddingTexts(request.texts),
    'interrupt-chat': (request) => validId(request.target),
    'generate-chat': hasChatPayload,
    'count-chat-tokens': hasChatPayload,
  } satisfies Record<GpuWorkerRequest['type'], (request: RequestFields) => boolean>),
);

export function isGpuWorkerRequest(value: unknown): value is GpuWorkerRequest {
  if (!isRecord(value) || !validId(value.id)) return false;

  return REQUEST_CHECKS.get(value.type)?.(value) ?? false;
}

function isWorkerError(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '' && value.length <= MAX_WORKER_ERROR_CHARS;
}

function isProgress(value: unknown): boolean {
  return isRecord(value) && typeof value.status === 'string' && value.status !== '';
}

export function isGpuWorkerReply(value: unknown): value is GpuWorkerReply {
  if (!isRecord(value) || !validId(value.id)) return false;
  if (value.type === 'progress') return isProgress(value.progress);

  if (value.type === 'text') {
    return typeof value.text === 'string' && value.text.length <= MAX_GPU_WORKER_TEXT_CHARS;
  }

  if (typeof value.ok !== 'boolean') return false;

  return value.ok ? Object.hasOwn(value, 'result') : isWorkerError(value.error);
}
