import type { ToolRunner } from '../../tools/tool-runner/index.ts';
import type { ContextItem } from '../../chats/chat-store/index.ts';
import type { TurnInfo } from '../provider-types.ts';

export type OllamaOptions = {
  catalogTimeout?: () => Promise<number | undefined>;
  /** http://127.0.0.1:<port>, checked by the config. */
  url: string;
  /** Sent as num_ctx on every request: Ollama's own default is far too small for the tools. */
  contextTokens: number;
  runner: ToolRunner;
  systemPrompt: (turnInfo: TurnInfo) => Promise<string>;
  renderContext: (items: ContextItem[], turnInfo: TurnInfo) => Promise<string>;
};

export type ToolCall = { function: { name: string; arguments: unknown } };
export type OllamaMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** Base64 image bytes, as Ollama's /api/chat accepts them. */
  images?: string[];
  thinking?: string;
  tool_calls?: ToolCall[];
  tool_name?: string;
};

export type OllamaChunk = {
  message?: { content?: string; thinking?: string; tool_calls?: ToolCall[] };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
};

export type OllamaShow = { capabilities?: string[]; thinking?: { values?: unknown[] } };
