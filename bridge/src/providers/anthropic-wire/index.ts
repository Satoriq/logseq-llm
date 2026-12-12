import { iterateServerSentEvents, openApiEventStream, parseToolArguments } from '../api-stream-utils.ts';
import type { ApiConversationSession, ApiProtocolAdapter, ApiRequestOptions, ApiResponseStep, ApiToolCall, ApiToolResult } from '../api-protocol-types.ts';
import type { AnthropicContentBlock } from './types.ts';

/**
 * Anthropic's Messages API. Blocks from a step go back unchanged in the next request of the same
 * turn: thinking blocks carry a signature, and tool calls need the thinking that led to them.
 */

const VERSION = '2026-10-21';
const MAX_TOKENS = 64_000;
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
/** If a safety check declines a request, these models let another Claude model take over. */
const HAS_FALLBACK = /^claude-(opus|sonnet|fable)-/;

/** Off isn't "off" on every model. Models with no way to turn thinking off don't offer it. */
function thinkingConfigurationFor(requestOptions: ApiRequestOptions): Record<string, unknown> {
  if (requestOptions.effort !== 'off') return { type: 'adaptive', display: 'summarized' };
  return requestOptions.model.includes('sonnet') ? { type: 'between_tools' } : { type: 'disabled' };
}

/** After a fallback, what the declined model did before it doesn't go back, and doesn't run. */
function responseBlocksAfterFallback(responseBlocks: AnthropicContentBlock[]): AnthropicContentBlock[] {
  const fallbackBlockIndex = responseBlocks.findLastIndex((contentBlock) => contentBlock.type === 'fallback');
  if (fallbackBlockIndex === -1) return responseBlocks;
  const textBeforeFallback = responseBlocks.slice(0, fallbackBlockIndex).filter((contentBlock) => contentBlock.type === 'text');
  return [...textBeforeFallback, ...responseBlocks.slice(fallbackBlockIndex + 1)];
}

export const anthropicMessagesAdapter: ApiProtocolAdapter = (requestOptions: ApiRequestOptions): ApiConversationSession => {
  const requestMessages: unknown[] = requestOptions.messages.map((message) => ({
    role: message.role,
    content:
      message.images && message.images.length > 0
        ? [
            { type: 'text', text: message.text },
            ...message.images.map((image) => ({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } })),
          ]
        : message.text,
  }));
  const toolDefinitions = requestOptions.tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.inputSchema }));
  const shouldAllowModelFallback = HAS_FALLBACK.test(requestOptions.model) && requestOptions.effort !== 'off';

  return {
    async step(streamHandlers): Promise<ApiResponseStep> {
      const httpResponse = await openApiEventStream(
        requestOptions,
        { 'x-api-key': requestOptions.key, 'anthropic-version': VERSION, ...(shouldAllowModelFallback ? { 'anthropic-beta': FALLBACK_BETA } : {}) },
        {
          model: requestOptions.model,
          max_tokens: MAX_TOKENS,
          stream: true,
          system: requestOptions.system,
          messages: requestMessages,
          ...(toolDefinitions.length > 0 ? { tools: toolDefinitions } : {}),
          // Caches the prompt, tools and earlier steps, so each round of a tool loop costs far less.
          cache_control: { type: 'ephemeral' },
          thinking: thinkingConfigurationFor(requestOptions),
          ...(requestOptions.effort === 'auto' || requestOptions.effort === 'off' ? {} : { output_config: { effort: requestOptions.effort } }),
          ...(shouldAllowModelFallback ? { fallbacks: 'default' } : {}),
        },
      );

      const responseBlocks: AnthropicContentBlock[] = [];
      const toolArgumentFragments = new Map<AnthropicContentBlock, string>();
      let stopReason = '';
      let refusalCategory: unknown = null;
      let inputTokens = 0;
      let outputTokens = 0;
      let cacheReadTokens = 0;
      let cacheWriteTokens = 0;
      for await (const streamEvent of iterateServerSentEvents(httpResponse)) {
        const currentContentBlock = responseBlocks.at(-1);
        if (streamEvent.type === 'error') throw new Error(`${requestOptions.label}: ${String(streamEvent.error?.message ?? 'stream error').slice(0, 300)}`);
        if (streamEvent.type === 'message_start') {
          const usage = streamEvent.message?.usage ?? {};
          const uncachedInputTokens = usage.input_tokens ?? 0;
          const cachedInputTokens = usage.cache_read_input_tokens ?? 0;
          const createdCacheTokens = usage.cache_creation_input_tokens ?? 0;
          inputTokens += uncachedInputTokens + cachedInputTokens + createdCacheTokens;
          cacheReadTokens += cachedInputTokens;
          cacheWriteTokens += createdCacheTokens;
        } else if (streamEvent.type === 'content_block_start') {
          responseBlocks.push({ ...streamEvent.content_block });
          if (streamEvent.content_block.type === 'tool_use') toolArgumentFragments.set(responseBlocks.at(-1) as AnthropicContentBlock, '');
        } else if (streamEvent.type === 'content_block_delta' && currentContentBlock) {
          const contentDelta = streamEvent.delta;
          if (contentDelta.type === 'text_delta') {
            currentContentBlock.text = `${currentContentBlock.text ?? ''}${contentDelta.text}`;
            streamHandlers.text(contentDelta.text);
          } else if (contentDelta.type === 'thinking_delta') {
            currentContentBlock.thinking = `${currentContentBlock.thinking ?? ''}${contentDelta.thinking}`;
            streamHandlers.thinking(contentDelta.thinking);
          } else if (contentDelta.type === 'signature_delta') {
            currentContentBlock.signature = contentDelta.signature;
          } else if (contentDelta.type === 'input_json_delta') {
            toolArgumentFragments.set(currentContentBlock, `${toolArgumentFragments.get(currentContentBlock) ?? ''}${contentDelta.partial_json}`);
          }
        } else if (streamEvent.type === 'message_delta') {
          stopReason = streamEvent.delta?.stop_reason ?? stopReason;
          refusalCategory = streamEvent.delta?.stop_details?.category ?? refusalCategory;
          outputTokens += streamEvent.usage?.output_tokens ?? 0;
        }
      }
      if (stopReason === '') throw new Error(`${requestOptions.label}: the reply ended early.`);

      const retainedResponseBlocks = responseBlocksAfterFallback(responseBlocks).filter((contentBlock) => contentBlock.type !== 'fallback' && !(contentBlock.type === 'text' && !contentBlock.text));
      const toolCalls: ApiToolCall[] = [];
      for (const contentBlock of retainedResponseBlocks) {
        if (contentBlock.type !== 'tool_use') continue;
        const parsedArguments = parseToolArguments(toolArgumentFragments.get(contentBlock) ?? '');
        // A tool_use block has to go back with an object, even when the model's JSON was broken.
        contentBlock.input = parsedArguments !== null && typeof parsedArguments === 'object' ? parsedArguments : {};
        toolCalls.push({ id: contentBlock.id, name: contentBlock.name, arguments: parsedArguments });
      }
      requestMessages.push({ role: 'assistant', content: retainedResponseBlocks });

      const replyWasRefused = stopReason === 'refusal';
      const responseStep: ApiResponseStep = {
        toolCalls: replyWasRefused ? [] : toolCalls,
        stop: replyWasRefused ? 'refusal' : stopReason === 'max_tokens' ? 'length' : 'end',
        inputTokens,
        outputTokens,
        usage: {
          inputTokens,
          outputTokens,
          ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
          ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
        },
      };
      if (replyWasRefused) responseStep.notice = `Claude declined this request${refusalCategory ? ` (${String(refusalCategory)})` : ''}.`;
      else if (responseBlocks.some((contentBlock) => contentBlock.type === 'fallback')) responseStep.notice = 'A safety check declined this on the model you picked, so another Claude model answered.';
      return responseStep;
    },

    addResults(toolResults: ApiToolResult[]): void {
      // All results of a step go back in one message.
      requestMessages.push({
        role: 'user',
        content: toolResults.map((toolResult) => ({
          type: 'tool_result',
          tool_use_id: toolResult.id,
          content: toolResult.text,
          ...(toolResult.isError ? { is_error: true } : {}),
        })),
      });
    },
  };
};
