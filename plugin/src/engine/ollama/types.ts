import type { Effort, ModelInfo, ProviderEvent } from '../../../../core/src/contracts/provider.ts';

/** The same effort vocabulary used by the existing local-provider picker. */
export type PluginOllamaEffort = Effort;

/** Buffered text messages accepted by the current text and one-shot tool-round transports. */
export type PluginOllamaMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
  /** Preserves an earlier local thought when a later plugin turn is added. */
  thinking?: string;
};

/** The narrow Ollama function declaration accepted by an unconstructed plugin tool loop. */
export type PluginOllamaToolDefinition = {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

/** A validated function call returned by one buffered Ollama tool round. It has not been executed. */
export type PluginOllamaToolCall = {
  function: {
    name: string;
    arguments: Record<string, unknown>;
  };
};

/**
 * A bounded, already-validated tool transcript for a later explicit round.
 * Tool results must be supplied by a future reviewed runner; this transport
 * neither creates nor executes them.
 */
export type PluginOllamaToolRoundMessage =
  | PluginOllamaMessage
  | {
      role: 'assistant';
      content: string;
      thinking?: string;
      toolCalls: readonly PluginOllamaToolCall[];
    }
  | {
      role: 'tool';
      content: string;
      toolName: string;
    };

/** A local, tool-capable model the plugin may offer once the beta chat flow exists. */
export type PluginOllamaModel = ModelInfo;

export type PluginOllamaUsage = {
  inputTokens?: number;
  outputTokens?: number;
};

/** A fully buffered `/api/chat` result. It has not run a tool or touched a graph. */
export type PluginOllamaCompletion = {
  text: string;
  thinking?: string;
  /** Only the context-limit signal is surfaced to a future panel. */
  doneReason?: 'length';
  usage?: PluginOllamaUsage;
};

/** A buffered response that may ask a future caller to run validated tools. */
export type PluginOllamaToolRoundCompletion = PluginOllamaCompletion & {
  toolCalls: PluginOllamaToolCall[];
};

/** One piece of note context for the browser-local transport (already privacy-checked by its producer). */
export type PluginOllamaContextPassage = { label: string; text: string };

export type PluginOllamaChatRequest = {
  model: string;
  messages: readonly PluginOllamaMessage[];
  contextTokens: number;
  effort?: PluginOllamaEffort;
  signal: AbortSignal;
  /**
   * Browser-local transport only: extra note context for the current question,
   * most important first. It is trimmed (from the end) before chat history.
   */
  passages?: readonly PluginOllamaContextPassage[];
};

/**
 * A transport-only tool round. It sends schemas and returns calls; it owns no
 * ToolRunner, graph, audit, review, storage or execution behavior.
 */
export type PluginOllamaToolRoundRequest = Omit<PluginOllamaChatRequest, 'messages'> & {
  messages: readonly PluginOllamaToolRoundMessage[];
  tools: readonly PluginOllamaToolDefinition[];
};

type SharedOllamaEvent = ProviderEvent<PluginOllamaUsage>;
type SharedOllamaStartEvent = Extract<SharedOllamaEvent, { type: 'model.start' }>;
type SharedOllamaEndEvent = Extract<SharedOllamaEvent, { type: 'model.end' }>;

/** Compatible with the shared lifecycle without activating a TurnRunner. */
export type PluginOllamaProviderEvent =
  | (SharedOllamaStartEvent & { operation: 'chat'; provider: 'ollama'; contextWindowTokens: number })
  | Extract<SharedOllamaEvent, { type: 'model.first_token' | 'thinking.delta' | 'text.delta' | 'notice' }>
  | (SharedOllamaEndEvent & { ok: true; contextWindowTokens: number });

export type PluginOllamaEventContext = {
  callId: string;
  model: string;
  contextTokens: number;
};
