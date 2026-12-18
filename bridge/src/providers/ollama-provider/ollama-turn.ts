import { localModelPromptCharacterBudget } from '../../../../core/src/shared/local-model-context.ts';
import type { ToolCaller, ToolRunner } from '../../tools/tool-runner/index.ts';
import type { ToolDef } from '../../tools/tool-contracts/index.ts';
import type { TurnRequest, TurnResult } from '../provider-types.ts';
import { ModelCallReporter } from '../model-call-reporter.ts';
import { ModelResponse } from './model-response.ts';
import type { OllamaClient } from './ollama-client.ts';
import { DROPPED, fitContext } from './ollama-conversation.ts';
import type { OllamaMessage } from './types.ts';

const KEEP_ALIVE = '5m';
const NOT_RUNNING = "Ollama isn't running. Open the Ollama app and try again.";

export type OllamaTurnOptions = {
  client: OllamaClient;
  runner: ToolRunner;
  caller: ToolCaller;
  request: TurnRequest;
  tools: readonly ToolDef[];
  messages: OllamaMessage[];
  contextTokens: number;
  think: boolean | string | undefined;
  /** Whether the model is in memory already. If not, the first answer waits for it to load. */
  isModelLoaded: () => Promise<boolean>;
};

/** One reply: the model answers, the bridge runs the tools it asks for, and it carries on from them. */
export function toolSchemas(tools: readonly ToolDef[]) {
  return tools.map((tool) => ({
    type: 'function',
    function: { name: tool.name, description: tool.description, parameters: tool.inputSchema },
  }));
}

export class OllamaTurn {
  readonly #options: OllamaTurnOptions;
  readonly #toolSchemas: unknown[];
  readonly #contextBudgetCharacters: number;
  readonly #usage = { inputTokens: 0, outputTokens: 0 };
  #turnStartIndex: number;
  #hasEmittedText = false;
  #reportedTrim = false;

  constructor(options: OllamaTurnOptions) {
    this.#options = options;
    this.#turnStartIndex = options.messages.length - 1;
    this.#toolSchemas = toolSchemas(options.tools);
    this.#contextBudgetCharacters =
      localModelPromptCharacterBudget(options.contextTokens) - JSON.stringify(this.#toolSchemas).length;
  }

  async run(): Promise<TurnResult> {
    try {
      // No limit on rounds: a long list takes many, and you can always press Stop.
      for (let round = 0; await this.#runRound(round); round++);

      return { stopReason: 'end', usage: this.#usage };
    } catch (error) {
      if (this.#options.request.signal.aborted) return { stopReason: 'cancelled', usage: this.#usage };

      const isNotRunning = (error as NodeJS.ErrnoException).code === 'ECONNREFUSED';
      return { stopReason: 'error', usage: this.#usage, error: isNotRunning ? NOT_RUNNING : (error as Error).message };
    }
  }

  #fitContext(): void {
    const { messages, request } = this.#options;
    const before = this.#turnStartIndex;
    this.#turnStartIndex = fitContext(messages, before, this.#contextBudgetCharacters);
    if (this.#reportedTrim) return;

    if (before !== this.#turnStartIndex || messages.some((item) => item.role === 'tool' && item.content === DROPPED)) {
      this.#reportedTrim = true;
      request.emit({
        type: 'notice',
        code: 'context.window',
        message:
          'Ollama context limit reached. Earlier messages or tool results were omitted from the model input. The saved chat is unchanged.',
      });
    }
  }
  /** Returns whether the model asked for tools, and so needs another round. */
  async #runRound(round: number): Promise<boolean> {
    const { messages } = this.#options;
    this.#fitContext();
    const { text, thinking, toolCalls } = await this.#callModel(round);
    if (text !== '') this.#hasEmittedText = true;
    if (toolCalls.length === 0) return false;

    // Thinking goes back with the tool calls: models need it to carry on from them.
    messages.push({ role: 'assistant', content: text, ...(thinking ? { thinking } : {}), tool_calls: toolCalls });

    for (const { function: call } of toolCalls) {
      const toolName = call?.name ?? '';
      messages.push({ role: 'tool', tool_name: toolName, content: await this.#runTool(toolName, call?.arguments) });
    }

    return true;
  }

  async #callModel(round: number): Promise<ModelResponse> {
    const { client, request, contextTokens } = this.#options;
    const reporter = new ModelCallReporter(request.emit, round);
    const response = new ModelResponse({
      reporter,
      contextWindowTokens: contextTokens,
      emit: request.emit,
      startsNewParagraph: this.#hasEmittedText,
    });
    // Start before the loading probe: this makes a 5-minute model-load / prompt-read wait
    // visible as TTFT rather than looking like the chat did nothing.
    reporter.start({ provider: 'ollama', model: request.model, contextWindowTokens: contextTokens });

    try {
      request.emit({ type: 'status', text: await this.#waitingText(round) });
      await response.read(await client.openChat(this.#chatRequest(), request.signal));
      return response;
    } catch (error) {
      response.fail(request.signal.aborted ? 'cancelled' : 'provider_error');
      throw error;
    } finally {
      this.#usage.inputTokens += response.usage.inputTokens;
      this.#usage.outputTokens += response.usage.outputTokens;
    }
  }

  /** Ollama says nothing until its first token, which can take minutes: say what it's doing. */
  async #waitingText(round: number): Promise<string> {
    if (round > 0) return 'Reading the results';

    const isLoaded = await this.#options.isModelLoaded();
    return isLoaded ? 'Reading the conversation' : `Loading ${this.#options.request.model} into memory`;
  }

  #chatRequest(): unknown {
    const { request, messages, contextTokens, think } = this.#options;
    return {
      model: request.model,
      messages,
      tools: this.#toolSchemas,
      stream: true,
      keep_alive: KEEP_ALIVE,
      options: { num_ctx: contextTokens },
      ...(think === undefined ? {} : { think }),
    };
  }

  async #runTool(toolName: string, toolArguments: unknown): Promise<string> {
    const { runner, caller } = this.#options;
    const { isError, text } = await runner.call(toolName, toolArguments, caller);
    const output = isError ? `Error: ${text}` : text;
    const maximumCharacters = Math.floor(this.#contextBudgetCharacters / 2);
    if (output.length <= maximumCharacters) return output;

    this.#options.request.emit({
      type: 'notice',
      code: 'context.window',
      message: `${toolName} reached the Ollama context limit. Request a smaller section or increase the model context.`,
    });
    return `${output.slice(0, maximumCharacters)}\n[output truncated]`;
  }
}
