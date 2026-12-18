import { compose } from '../prompt-view.ts';
import type { ModelInfo, Provider, TurnRequest, TurnResult } from '../provider-types.ts';
import { renderAttachedNotes, turnInfoFor } from '../turn-prompt.ts';
import { OllamaClient } from './ollama-client.ts';
import { formatTodayLine } from '../provider-utils.ts';
import { WEB_SEARCH_OFF } from '../provider-constants.ts';
import { localModelPromptCharacterBudget } from '../../../../core/src/shared/local-model-context.ts';
import { buildConversation, fitContext } from './ollama-conversation.ts';
import { effortsFor, isChatModel, isCloudModel, thinkFor } from './ollama-models.ts';
import { OllamaTurn, toolSchemas } from './ollama-turn.ts';
import type { OllamaOptions, OllamaShow } from './types.ts';

export { fitContext } from './ollama-conversation.ts';
export { effortsFor, isChatModel, isCloudModel } from './ollama-models.ts';
export type { OllamaMessage, OllamaOptions } from './types.ts';

const MODELS_TTL_MS = 30_000;

/**
 * A local model through Ollama on this Mac, reached over 127.0.0.1 only. Nothing leaves the
 * machine, so it gets the local view of the notes (#private and local-only included). Ollama
 * keeps no chat, so the bridge sends the transcript and runs the tool loop itself, through the
 * same ToolRunner as every other model: same privacy filter, cards and audit log.
 */
export class OllamaProvider implements Provider {
  readonly id = 'ollama';
  readonly label = 'Ollama';
  readonly locality = 'local' as const;
  readonly imageInput = true;
  readonly #dependencies: OllamaOptions;
  readonly #client: OllamaClient;
  catalogError?: string;
  #modelCatalog: { at: number; list: ModelInfo[] } | null = null;
  #thinkingLevelsByModel = new Map<string, string[]>();

  constructor(dependencies: OllamaOptions) {
    this.#dependencies = dependencies;
    this.#client = new OllamaClient(dependencies.url);
  }

  /** Local chat models that can use tools. Empty when Ollama isn't running, so the panel doesn't offer it. */
  async models(): Promise<ModelInfo[]> {
    if (this.#modelCatalog && Date.now() - this.#modelCatalog.at < MODELS_TTL_MS) return this.#modelCatalog.list;

    return this.#refresh(await this.#dependencies.catalogTimeout?.());
  }
  async #refresh(timeoutMs?: number): Promise<ModelInfo[]> {
    const availableModels: ModelInfo[] = [];
    const thinking = new Map<string, string[]>();

    try {
      const modelListResponse = await this.#client.fetchJson<{
        models?: { name: string; remote_host?: string }[];
      }>({ method: 'GET', path: '/api/tags' }, timeoutMs);

      for (const modelSummary of modelListResponse.models ?? []) {
        if (isCloudModel(modelSummary.name) || modelSummary.remote_host) continue;

        const modelDetails = await this.#client.fetchJson<OllamaShow>(
          {
            method: 'POST',
            path: '/api/show',
            body: { model: modelSummary.name },
          },
          timeoutMs,
        );
        if (!isChatModel(modelDetails)) continue;

        const { efforts, levels } = effortsFor(modelDetails);
        thinking.set(modelSummary.name, levels);
        availableModels.push({ id: modelSummary.name, label: modelSummary.name, efforts });
      }
    } catch {
      this.catalogError = 'Could not refresh the Ollama model list. Check Ollama or increase the discovery timeout.';
      return [];
    }

    this.catalogError = undefined;
    this.#thinkingLevelsByModel = thinking;
    this.#modelCatalog = { at: Date.now(), list: availableModels };
    return availableModels;
  }

  /**
   * Whether Ollama holds the model in memory at our context size. If not, the request loads it
   * first (several GB from disk). Unknown (an older Ollama, or no answer) counts as loaded.
   */
  async #isModelLoaded(model: string): Promise<boolean> {
    const qualifiedModelName = model.includes(':') ? model : `${model}:latest`;

    try {
      const runningModels = await this.#client.fetchJson<{
        models?: { name?: string; model?: string; context_length?: number }[];
      }>({ method: 'GET', path: '/api/ps' });
      const runningModel = runningModels.models?.find(
        (candidate) => candidate.name === qualifiedModelName || candidate.model === qualifiedModelName,
      );
      return (
        runningModel !== undefined &&
        (runningModel.context_length === undefined || runningModel.context_length === this.#dependencies.contextTokens)
      );
    } catch {
      return true;
    }
  }

  async preview(request: TurnRequest) {
    return (await this.#prepare(request)).view;
  }

  async #prepare(request: TurnRequest) {
    const { runner, renderContext, systemPrompt, contextTokens } = this.#dependencies;
    const tools = await runner.toolsFor(this.locality, request.mode);
    const info = turnInfoFor(this, request);
    const { system, prompt, view, passages } = compose(request, info, {
      attached: await renderAttachedNotes(request, info, renderContext),
      base: await systemPrompt(info),
      local: true,
      today: formatTodayLine(new Date(), WEB_SEARCH_OFF),
      tools: JSON.stringify(toolSchemas(tools)),
    });
    const messages = buildConversation({ systemPrompt: system, messages: request.messages, prompt });
    const trimmed = messages.slice();
    fitContext(
      trimmed,
      trimmed.length - 1,
      localModelPromptCharacterBudget(contextTokens) - JSON.stringify(toolSchemas(tools)).length,
    );

    for (const message of trimmed.slice(1, -1)) {
      view.sections.push({ label: `History · ${message.role}`, text: message.content });
    }

    if (trimmed.length < messages.length) view.warnings.push('Earlier history omitted to fit the local context.');

    return { messages, tools, view, info: { ...info, passages } };
  }

  async runTurn(turnRequest: TurnRequest): Promise<TurnResult> {
    const { runner, contextTokens } = this.#dependencies;
    const { model, signal } = turnRequest;

    if (isCloudModel(model)) {
      return { stopReason: 'error', error: 'Cloud models are refused: they would send your notes off this Mac.' };
    }

    const { messages, tools, view, info: turnInfo } = await this.#prepare(turnRequest);
    turnRequest.capture?.(view);
    const turn = new OllamaTurn({
      client: this.#client,
      runner,
      caller: { ...turnInfo, signal },
      request: turnRequest,
      tools,
      messages,
      contextTokens,
      think: thinkFor(turnRequest.effort, this.#thinkingLevelsByModel.get(model) ?? []),
      isModelLoaded: () => this.#isModelLoaded(model),
    });
    return turn.run();
  }
}
