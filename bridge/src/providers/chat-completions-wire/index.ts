import { iterateServerSentEvents, openApiEventStream } from '../api-stream-utils.ts';
import type {
  ApiConversationSession,
  ApiProtocolAdapter,
  ApiRequestOptions,
  ApiResponseStep,
  ApiStreamHandlers,
  ApiToolResult,
} from '../api-protocol-types.ts';
import { CompletionStream } from './completion-stream.ts';
import type { ChatCompletionsAdapterOptions } from './types.ts';

/**
 * Chat Completions, which Gemini, DeepSeek, Mistral and OpenRouter speak. A tool call arrives in
 * pieces and is put together by its index. Whatever else a provider attaches to a call or a
 * message goes back with it, such as Gemini's thought signature in extra_content.
 */

class ChatCompletionsSession implements ApiConversationSession {
  readonly #options: ApiRequestOptions;
  readonly #adapterOptions: ChatCompletionsAdapterOptions;
  readonly #messages: unknown[];

  constructor(options: ApiRequestOptions, adapterOptions: ChatCompletionsAdapterOptions) {
    this.#options = options;
    this.#adapterOptions = adapterOptions;
    this.#messages = [{ role: 'system', content: options.system }, ...options.messages.map(requestMessage)];
  }

  async step(handlers: ApiStreamHandlers): Promise<ApiResponseStep> {
    const { key, label } = this.#options;
    const response = await openApiEventStream(this.#options, { authorization: `Bearer ${key}` }, this.#requestBody());
    const { preserveReasoningDetails = false } = this.#adapterOptions;
    const stream = new CompletionStream({ label, handlers, preserveReasoningDetails });
    for await (const event of iterateServerSentEvents(response)) stream.receive(event);

    const { message, step } = stream.finish();
    this.#messages.push(message);
    return step;
  }

  #requestBody(): Record<string, unknown> {
    const { model, tools, extraBody } = this.#options;
    return {
      model,
      messages: this.#messages,
      ...(tools.length > 0 ? { tools: tools.map(toolDefinition) } : {}),
      stream: true,
      stream_options: { include_usage: true },
      ...this.#reasoningRequest(),
      ...extraBody,
    };
  }

  #reasoningRequest(): Record<string, unknown> {
    const { sendEffort, effort: requestedEffort } = this.#options;
    if (!sendEffort || requestedEffort === 'auto') return {};

    const effort = requestedEffort === 'off' ? 'none' : requestedEffort;
    return this.#adapterOptions.reasoningRequest === 'nested'
      ? { reasoning: { effort } }
      : { reasoning_effort: effort };
  }

  addResults(toolResults: ApiToolResult[]): void {
    for (const { id, name, text, isError } of toolResults) {
      this.#messages.push({
        role: 'tool',
        tool_call_id: id,
        content: isError ? `Error: ${text}` : text,
        ...(this.#options.namedResults ? { name } : {}),
      });
    }
  }
}

function requestMessage({ role, text, images = [] }: ApiRequestOptions['messages'][number]): unknown {
  if (images.length === 0) return { role, content: text };

  const imageParts = images.map((image) => ({
    type: 'image_url',
    image_url: { url: `data:${image.mediaType};base64,${image.data}` },
  }));
  return { role, content: [{ type: 'text', text }, ...imageParts] };
}

function toolDefinition({ name, description, inputSchema }: ApiRequestOptions['tools'][number]): unknown {
  return { type: 'function', function: { name, description, parameters: inputSchema } };
}

export function createChatCompletionsAdapter(adapterOptions: ChatCompletionsAdapterOptions = {}): ApiProtocolAdapter {
  return (requestOptions) => new ChatCompletionsSession(requestOptions, adapterOptions);
}

export const chatCompletionsAdapter = createChatCompletionsAdapter();
export const openRouterChatCompletionsAdapter = createChatCompletionsAdapter({
  reasoningRequest: 'nested',
  preserveReasoningDetails: true,
});
