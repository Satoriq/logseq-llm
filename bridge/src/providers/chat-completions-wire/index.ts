import { iterateServerSentEvents, openApiEventStream, parseToolArguments } from '../api-stream-utils.ts';
import type { ApiConversationSession, ApiProtocolAdapter, ApiRequestOptions, ApiResponseStep, ApiToolCall, ApiToolResult } from '../api-protocol-types.ts';
import { sameJson } from '../../shared/json-utils.ts';
import type { ChatCompletionToolCall, ChatCompletionsAdapterOptions } from './types.ts';

/**
 * Chat Completions, which Gemini, DeepSeek, Mistral and OpenRouter speak. A tool call arrives in
 * pieces and is put together by its index. Whatever else a provider attaches to a call or a
 * message goes back with it, such as Gemini's thought signature in extra_content.
 */

/** Handles providers that repeat a cumulative detail array as well as one that sends new pieces. */
function mergeReasoningDetails(previous: unknown[], next: unknown[]): unknown[] {
  if (previous.length === 0 || next.length === 0) return previous.length === 0 ? [...next] : previous;
  if (next.length >= previous.length && sameJson(next.slice(0, previous.length), previous)) return [...next];
  if (previous.length >= next.length && sameJson(previous.slice(0, next.length), next)) return previous;
  return [...previous, ...next];
}

export function createChatCompletionsAdapter(options: ChatCompletionsAdapterOptions = {}): ApiProtocolAdapter {
  return (requestOptions: ApiRequestOptions): ApiConversationSession => {
    const requestMessages: unknown[] = [
      { role: 'system', content: requestOptions.system },
      ...requestOptions.messages.map((message) => ({
        role: message.role,
        content:
          message.images && message.images.length > 0
            ? [
                { type: 'text', text: message.text },
                ...message.images.map((image) => ({ type: 'image_url', image_url: { url: `data:${image.mediaType};base64,${image.data}` } })),
              ]
            : message.text,
      })),
    ];
    const toolDefinitions = requestOptions.tools.map((tool) => ({ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.inputSchema } }));

    return {
      async step(streamHandlers): Promise<ApiResponseStep> {
        const requestedReasoningEffort = requestOptions.effort === 'off' ? 'none' : requestOptions.effort;
        const reasoningRequest = requestOptions.sendEffort && requestOptions.effort !== 'auto'
          ? options.reasoningRequest === 'nested'
            ? { reasoning: { effort: requestedReasoningEffort } }
            : { reasoning_effort: requestedReasoningEffort }
          : {};
        const httpResponse = await openApiEventStream(requestOptions, { authorization: `Bearer ${requestOptions.key}` }, {
          model: requestOptions.model,
          messages: requestMessages,
          ...(toolDefinitions.length > 0 ? { tools: toolDefinitions } : {}),
          stream: true,
          stream_options: { include_usage: true },
          ...reasoningRequest,
          ...requestOptions.extraBody,
        });

        let assistantText = '';
        let reasoningText = '';
        let reasoningDetails: unknown[] = [];
        let finishReason = '';
        let inputTokens = 0;
        let outputTokens = 0;
        let cacheReadTokens = 0;
        const partialToolCalls: ChatCompletionToolCall[] = [];
        for await (const streamEvent of iterateServerSentEvents(httpResponse)) {
          if (streamEvent.error) throw new Error(`${requestOptions.label}: ${String(streamEvent.error.message ?? 'the reply failed').slice(0, 300)}`);
          if (streamEvent.usage) {
            inputTokens = streamEvent.usage.prompt_tokens ?? inputTokens;
            outputTokens = streamEvent.usage.completion_tokens ?? outputTokens;
            const cached = streamEvent.usage.prompt_tokens_details?.cached_tokens;
            if (typeof cached === 'number') cacheReadTokens = cached;
          }
          const responseChoice = streamEvent.choices?.[0];
          if (!responseChoice) continue;
          const delta = responseChoice.delta ?? {};
          if (delta.content) {
            assistantText += delta.content;
            streamHandlers.text(delta.content);
          }
          if (delta.reasoning_content) {
            reasoningText += delta.reasoning_content;
            // OpenRouter's chain-of-thought may be raw. Keep it only for the next tool request.
            if (!options.preserveReasoningDetails) streamHandlers.thinking(delta.reasoning_content);
          }
          if (options.preserveReasoningDetails && Array.isArray(delta.reasoning_details)) reasoningDetails = mergeReasoningDetails(reasoningDetails, delta.reasoning_details);
          for (const toolCallDelta of delta.tool_calls ?? []) {
            const callIndex = typeof toolCallDelta.index === 'number' ? toolCallDelta.index : partialToolCalls.length;
            const { index: _index, function: functionDelta, ...callMetadata } = toolCallDelta;
            const partialToolCall = (partialToolCalls[callIndex] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
            Object.assign(partialToolCall, callMetadata);
            if (functionDelta?.name) partialToolCall.function.name = functionDelta.name;
            if (functionDelta?.arguments) {
              partialToolCall.function.arguments += typeof functionDelta.arguments === 'string' ? functionDelta.arguments : JSON.stringify(functionDelta.arguments);
            }
          }
          if (responseChoice.finish_reason) finishReason = responseChoice.finish_reason;
        }
        if (finishReason === '') throw new Error(`${requestOptions.label}: the reply ended early.`);

        const toolCalls = partialToolCalls.filter(Boolean).map((toolCall, callIndex) => ({ ...toolCall, id: toolCall.id || `call_${callIndex}` }));
        requestMessages.push({
          role: 'assistant',
          content: assistantText,
          ...(reasoningText ? { reasoning_content: reasoningText } : {}),
          ...(reasoningDetails.length > 0 ? { reasoning_details: reasoningDetails } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        });
        const replyWasLengthLimited = finishReason === 'length';
        const replyWasContentFiltered = finishReason === 'content_filter';
        const executableToolCalls: ApiToolCall[] = replyWasLengthLimited || replyWasContentFiltered
          ? []
          : toolCalls.map((toolCall) => ({ id: toolCall.id, name: toolCall.function.name, arguments: parseToolArguments(toolCall.function.arguments) }));
        const responseStep: ApiResponseStep = {
          toolCalls: executableToolCalls,
          stop: replyWasContentFiltered ? 'refusal' : replyWasLengthLimited ? 'length' : 'end',
          inputTokens,
          outputTokens,
          usage: { inputTokens, outputTokens, ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}) },
        };
        if (replyWasContentFiltered) responseStep.notice = `${requestOptions.label} blocked this reply with its content filter.`;
        return responseStep;
      },

      addResults(toolResults: ApiToolResult[]): void {
        for (const toolResult of toolResults) {
          requestMessages.push({
            role: 'tool',
            tool_call_id: toolResult.id,
            content: toolResult.isError ? `Error: ${toolResult.text}` : toolResult.text,
            ...(requestOptions.namedResults ? { name: toolResult.name } : {}),
          });
        }
      }
    };
  };
}

export const chatCompletionsAdapter = createChatCompletionsAdapter();
export const openRouterChatCompletionsAdapter = createChatCompletionsAdapter({ reasoningRequest: 'nested', preserveReasoningDetails: true });
