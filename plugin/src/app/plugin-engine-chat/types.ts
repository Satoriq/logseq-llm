import type { NativeHuggingFaceChat } from '../../engine/native-huggingface-chat/index.ts';
import type { ContentReviewOptions } from '../../engine/content-review/index.ts';
import type { PluginEngineNativeReadOnlyRuntime } from '../../engine/native-read-only-runtime/index.ts';
import type { PluginOllamaModel } from '../../engine/ollama/index.ts';
import type { ToolApprovalPort, ToolEventSink } from '../../engine/tool-runner/index.ts';
import type { SendInput } from '../../transport/bridge-client/index.ts';

export type QuestionImage = { mediaType: string; data: string };

/** The app owns browser-local models; this exposes only status/restart controls to the panel. */
export type NativeQwenControls = {
  preview?: NativeHuggingFaceChat['preview'];
  capture?: NativeHuggingFaceChat['capture'];
  status: (model?: string) => 'not-prepared' | 'preparing' | 'ready';
  prepare: (model?: string) => Promise<void>;
  restart: (model?: string) => Promise<void>;
  /** Streams visible reply text for one turn's signal; returns the unsubscribe function. */
  streamTo?: (signal: AbortSignal, listener: (text: string) => void) => () => void;
  /** Attaches the question's images for one turn's signal (Qwen3.5); returns the detach function. */
  attachImages?: (signal: AbortSignal, images: readonly QuestionImage[]) => () => void;
  /** Whether this browser-local model reads images. */
  readsImages?: (model: string) => boolean;
};

export type NativeReviewHooks = Pick<ContentReviewOptions, 'request' | 'resolved' | 'cancel' | 'notice'> &
  ToolApprovalPort;

export type PluginEngineChatClientOptions = {
  /** Builds the host-bound runtime only when the Plugin-engine route is selected. */
  createRuntime: (
    events: (chatId: string) => ToolEventSink,
    review: NativeReviewHooks,
  ) => Promise<PluginEngineNativeReadOnlyRuntime>;
  /** Lists curated local browser models. Artifact fetch starts only on an explicit turn. */
  models: () => Promise<PluginOllamaModel[]>;
  contextTokens?: number;
  now?: () => number;
  /** Test seam; production requires a UUID suitable for the durable chat store. */
  createTurnId?: () => string;
  /** Test seam; production requires a UUID suitable for the existing card UI. */
  createApprovalId?: () => string;
  nativeQwen?: NativeQwenControls;
};

/** The one reply a chat is working on. */
export type ActiveTurn = {
  instructions?: string;
  chatId: string;
  turnId: string;
  text: string;
  model: string;
  effort: SendInput['effort'];
  images: readonly QuestionImage[];
  controller: AbortController;
};
