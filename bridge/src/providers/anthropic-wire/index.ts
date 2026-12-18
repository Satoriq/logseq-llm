import { anthropicBlock } from '../anthropic-block.ts';
import { iterateServerSentEvents, openApiEventStream } from '../api-stream-utils.ts';
import type {
  ApiConversationSession,
  ApiProtocolAdapter,
  ApiRequestOptions,
  ApiResponseStep,
  ApiStreamHandlers,
  ApiToolResult,
} from '../api-protocol-types.ts';
import { AnthropicMessageStream } from './message-stream.ts';

/**
 * Anthropic's Messages API. Blocks from a step go back unchanged in the next request of the same
 * turn: thinking blocks carry a signature, and tool calls need the thinking that led to them.
 */

const VERSION = '2026-10-21';

const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** If a safety check declines a request, these models let another Claude model take over. */
const HAS_FALLBACK = /^claude-(opus|sonnet|fable)-/;

/** Off isn't "off" on every model. Models with no way to turn thinking off don't offer it. */
function thinkingConfigurationFor(requestOptions: ApiRequestOptions): Record<string, unknown> {
  if (requestOptions.effort !== 'off') return { type: 'adaptive', display: 'summarized' };

  return requestOptions.model.includes('sonnet') ? { type: 'between_tools' } : { type: 'disabled' };
}

export const anthropicMessagesAdapter: ApiProtocolAdapter = (requestOptions) => new AnthropicSession(requestOptions);

// Messages requires max_tokens. Use the model's own maximum for every step in this turn.
async function modelOutputTokens({ url, model, key, signal }: ApiRequestOptions): Promise<number> {
  const endpoint = new URL('models/' + encodeURIComponent(model), url);
  const response = await fetch(endpoint, {
    headers: { 'x-api-key': key, 'anthropic-version': VERSION },
    signal,
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`Anthropic model lookup failed (HTTP ${response.status}) for ${model}.`);

  const info = (await response.json()) as { max_tokens?: unknown };
  const tokens = info?.max_tokens;
  if (typeof tokens !== 'number' || !Number.isSafeInteger(tokens) || tokens <= 0) {
    throw new Error(`Anthropic returned no valid output maximum for ${model}.`);
  }

  return tokens;
}

class AnthropicSession implements ApiConversationSession {
  #maxTokens?: number;
  readonly #options: ApiRequestOptions;
  readonly #messages: unknown[];

  constructor(options: ApiRequestOptions) {
    this.#options = options;
    this.#messages = options.messages.map(requestMessage);
  }

  async step(handlers: ApiStreamHandlers): Promise<ApiResponseStep> {
    const { key, label, model, effort } = this.#options;
    const allowsFallback = HAS_FALLBACK.test(model) && effort !== 'off';
    this.#maxTokens ??= await modelOutputTokens(this.#options);
    const response = await openApiEventStream(
      this.#options,
      {
        'x-api-key': key,
        'anthropic-version': VERSION,
        ...(allowsFallback ? { 'anthropic-beta': FALLBACK_BETA } : {}),
      },
      { ...this.#requestBody(), ...(allowsFallback ? { fallbacks: 'default' } : {}) },
    );
    const stream = new AnthropicMessageStream(label, handlers);
    for await (const event of iterateServerSentEvents(response)) stream.receive(event);

    const { content, step } = stream.finish();
    this.#messages.push({ role: 'assistant', content });
    return step;
  }

  #requestBody(): Record<string, unknown> {
    const { model, effort, system, tools } = this.#options;
    return {
      model,
      max_tokens: this.#maxTokens,
      stream: true,
      system,
      messages: this.#messages,
      ...(tools.length > 0 ? { tools: tools.map(toolDefinition) } : {}),
      // Caches the prompt, tools and earlier steps, so each round of a tool loop costs far less.
      cache_control: { type: 'ephemeral' },
      thinking: thinkingConfigurationFor(this.#options),
      ...(effort === 'auto' || effort === 'off' ? {} : { output_config: { effort } }),
    };
  }

  /** All results of a step go back in one message. */
  addResults(toolResults: ApiToolResult[]): void {
    this.#messages.push({
      role: 'user',
      content: toolResults.map((toolResult) => ({
        type: 'tool_result',
        tool_use_id: toolResult.id,
        content: toolResult.text,
        ...(toolResult.isError ? { is_error: true } : {}),
      })),
    });
  }
}

function requestMessage({ role, text, images = [], pdfs = [] }: ApiRequestOptions['messages'][number]): unknown {
  if (!images.length && !pdfs.length) return { role, content: text };

  const media = [...images, ...pdfs].map(anthropicBlock);
  return { role, content: [{ type: 'text', text }, ...media] };
}

function toolDefinition({ name, description, inputSchema }: ApiRequestOptions['tools'][number]): unknown {
  return { name, description, input_schema: inputSchema };
}
