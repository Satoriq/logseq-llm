import { iterateServerSentEvents, openApiEventStream, parseToolArguments } from './api-stream-utils.ts';
import type { ApiConversationSession, ApiProtocolAdapter, ApiRequestOptions, ApiResponseStep, ApiToolCall, ApiToolResult } from './api-protocol-types.ts';

/**
 * The Responses API (OpenAI, xAI). OpenAI's current models need it for tool calling.
 * store: false keeps notes off the provider's servers, so the bridge carries the conversation:
 * each step's output items, reasoning included, go back unchanged in the next request.
 */

export const responsesApiAdapter: ApiProtocolAdapter = (requestOptions: ApiRequestOptions): ApiConversationSession => {
  const requestInput: unknown[] = requestOptions.messages.map((message) => ({
    role: message.role,
    content:
      message.images && message.images.length > 0
        ? [
            { type: 'input_text', text: message.text },
            ...message.images.map((image) => ({ type: 'input_image', image_url: `data:${image.mediaType};base64,${image.data}` })),
          ]
        : message.text,
  }));
  const toolDefinitions = requestOptions.tools.map((tool) => ({ type: 'function', name: tool.name, description: tool.description, parameters: tool.inputSchema }));
  const requestedReasoningEffort = requestOptions.effort === 'off' ? 'none' : requestOptions.effort;

  return {
    async step(streamHandlers): Promise<ApiResponseStep> {
      const httpResponse = await openApiEventStream(requestOptions, { authorization: `Bearer ${requestOptions.key}` }, {
        model: requestOptions.model,
        instructions: requestOptions.system,
        input: requestInput,
        ...(toolDefinitions.length > 0 ? { tools: toolDefinitions } : {}),
        stream: true,
        store: false,
        ...(requestOptions.sendEffort && requestOptions.effort !== 'auto' ? { reasoning: { effort: requestedReasoningEffort } } : {}),
      });

      let completedResponse: Record<string, any> | null = null;
      let receivedIncompleteResponse = false;
      for await (const streamEvent of iterateServerSentEvents(httpResponse)) {
        if (streamEvent.type === 'response.output_text.delta') streamHandlers.text(String(streamEvent.delta ?? ''));
        else if (streamEvent.type === 'response.reasoning_summary_text.delta') streamHandlers.thinking(String(streamEvent.delta ?? ''));
        else if (streamEvent.type === 'response.completed') completedResponse = streamEvent.response;
        else if (streamEvent.type === 'response.incomplete') {
          completedResponse = streamEvent.response;
          receivedIncompleteResponse = true;
        } else if (streamEvent.type === 'response.failed' || streamEvent.type === 'error') {
          const providerErrorMessage = streamEvent.response?.error?.message ?? streamEvent.error?.message ?? streamEvent.message ?? 'the reply failed';
          throw new Error(`${requestOptions.label}: ${String(providerErrorMessage).slice(0, 300)}`);
        }
      }
      if (!completedResponse) throw new Error(`${requestOptions.label}: the reply ended early.`);

      const responseOutputItems = (completedResponse.output ?? []) as Record<string, any>[];
      requestInput.push(...responseOutputItems);
      const toolCalls: ApiToolCall[] = responseOutputItems
        .filter((outputItem) => outputItem.type === 'function_call')
        .map((outputItem) => ({
          id: outputItem.call_id,
          name: outputItem.name,
          arguments: parseToolArguments(String(outputItem.arguments ?? '')),
        }));
      const inputTokens = completedResponse.usage?.input_tokens ?? 0;
      const outputTokens = completedResponse.usage?.output_tokens ?? 0;
      const cacheReadTokens = completedResponse.usage?.input_tokens_details?.cached_tokens;
      const reasoningTokens = completedResponse.usage?.output_tokens_details?.reasoning_tokens;
      return {
        toolCalls: receivedIncompleteResponse ? [] : toolCalls,
        stop: receivedIncompleteResponse ? 'length' : 'end',
        inputTokens,
        outputTokens,
        usage: {
          inputTokens,
          outputTokens,
          ...(typeof cacheReadTokens === 'number' ? { cacheReadTokens } : {}),
          ...(typeof reasoningTokens === 'number' ? { reasoningTokens } : {}),
        },
      };
    },

    addResults(toolResults: ApiToolResult[]): void {
      for (const toolResult of toolResults) {
        requestInput.push({
          type: 'function_call_output',
          call_id: toolResult.id,
          output: toolResult.isError ? `Error: ${toolResult.text}` : toolResult.text,
        });
      }
    },
  };
};
