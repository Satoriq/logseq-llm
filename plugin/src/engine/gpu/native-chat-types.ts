/** The shapes of a browser-local chat request, its progress and its reply. */

/** One user-attached image for the current question (base64 bytes). */
export type NativeChatImage = { mediaType: string; data: string };

export type NativeChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: NativeToolCall[];
  toolName?: string;
};

export type NativeToolDefinition = {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
};

/** What the model reads for one reply: the transcript, the tools on offer and any attached images. */
export type NativeChatPrompt = {
  messages: readonly NativeChatMessage[];
  tools?: readonly NativeToolDefinition[] | undefined;
  /** Images attached to the current question (Qwen3.5 only). */
  images?: readonly NativeChatImage[] | undefined;
};

export type NativeToolCall = { function: { name: string; arguments: Record<string, unknown> } };

export type NativeChatGeneration = {
  text: string;
  thinking?: string;
  toolCalls: NativeToolCall[];
  /** The reply stopped at NATIVE_CHAT_MAX_NEW_TOKENS rather than finishing. */
  truncated?: boolean;
  /** Stop interrupted the generation; the text is what was produced so far. */
  interrupted?: boolean;
};

export type NativeModelProgress = {
  status: string;
  file?: string;
  loaded?: number;
  total?: number;
  progress?: number;
  tokens?: number;
  elapsedMs?: number;
  detail?: string;
};

export type NativeGenerateOptions = {
  onProgress?: (progress: NativeModelProgress) => void;
  /** Visible reply text as it is generated; tool-call and reasoning markup never appear. */
  onText?: (text: string) => void;
  /** Receives this generation's interrupt handle as soon as it starts. */
  onInterruptible?: (interrupt: () => void) => void;
  maxNewTokens?: number;
  /** Qwen3.5 only: images attached to the current question. */
  images?: readonly NativeChatImage[];
};
