import type { AskLimit } from '../chats/limit-question.ts';
import type { ImageAttachment, PdfAttachment } from '../chats/chat-store/index.ts';
import type { ToolDef } from '../tools/tool-contracts/index.ts';
import type { Effort } from './provider-types.ts';

/** Shared representation of one tool call across API streaming protocols. */
export type ApiToolCall = { id: string; name: string; arguments: unknown };

export type ApiResponseStep = {
  toolCalls: ApiToolCall[];
  stop: 'end' | 'length' | 'refusal';
  notice?: string;
  inputTokens: number;
  outputTokens: number;
  /** Optional provider cache/reasoning breakdown; totals above remain the portable fields. */
  usage?: Record<string, number>;
};

export type ApiToolResult = { id: string; name: string; text: string; isError: boolean };

export type ApiStreamHandlers = { text: (textDelta: string) => void; thinking: (thinkingDelta: string) => void };

export type ApiRequestOptions = {
  askLimit?: AskLimit;
  retries?: number;
  onRetry?: (message: string) => void;
  label: string;
  url: string;
  key: string;
  model: string;
  effort: Effort;
  system: string;
  /** Earlier turns, then the new message. Images are only ever user attachments. */
  messages: {
    role: 'user' | 'assistant';
    text: string;
    images?: readonly ImageAttachment[];
    pdfs?: readonly PdfAttachment[];
  }[];
  tools: ToolDef[];
  signal: AbortSignal;
  /** Added to every request body, for what one provider needs. */
  extraBody?: Record<string, unknown>;
  /** Tool results carry the tool's name too. */
  namedResults?: boolean;
  /** Sends the effort level. Some providers don't take it. */
  sendEffort?: boolean;
};

export type ApiConversationSession = {
  step: (streamHandlers: ApiStreamHandlers) => Promise<ApiResponseStep>;
  addResults: (toolResults: ApiToolResult[]) => void;
};

/** Adapts one provider's streaming protocol to the bridge's common API conversation loop. */
export type ApiProtocolAdapter = (requestOptions: ApiRequestOptions) => ApiConversationSession;
