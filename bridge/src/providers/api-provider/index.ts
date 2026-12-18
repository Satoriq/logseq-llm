import { compose } from '../prompt-view.ts';
import { LimitDeclined } from '../../chats/limit-question.ts';
import { messageImages, messageText } from '../../chats/chat-store/index.ts';
import type { StoredMessage } from '../../chats/chat-store/index.ts';
import type {
  ApiConversationSession,
  ApiRequestOptions,
  ApiResponseStep,
  ApiToolCall,
  ApiToolResult,
} from '../api-protocol-types.ts';
import { CONSULT_PROMPT } from '../consultation-prompt.ts';
import { WEB_SEARCH_OFF } from '../provider-constants.ts';
import type { ConsultRequest, ModelInfo, Provider, TurnInfo, TurnRequest, TurnResult } from '../provider-types.ts';
import { formatTodayLine } from '../provider-utils.ts';
import { renderAttachedNotes, turnInfoFor } from '../turn-prompt.ts';
import { AUTO_EFFORT_ONLY } from './api-provider-constants.ts';
import { runToolLoop } from './tool-loop.ts';
import type { ApiPreset, ApiProviderOptions } from './types.ts';
import { toMilliseconds } from '../../../../core/src/shared/units.ts';

export { API_PRESETS } from './api-provider-constants.ts';

export type { ApiPreset, ApiProviderOptions } from './types.ts';

/**
 * Cloud models through their own APIs, with a key from the Keychain. What's sent is the cloud
 * view, like `claude -p`: the filtered transcript, filtered context and memory, and the same
 * tools through ToolRunner. A provider is only offered once it has a key.
 *
 * Addresses are fixed here on purpose: config can't point a key at another host.
 */

const RETRY_MS = 10_000;
const KEY_TTL_MS = 30_000;
const CATALOG_TTL_MS = toMilliseconds({ minutes: 5 });

export class ApiProvider implements Provider {
  readonly id: string;
  readonly label: string;
  readonly locality = 'cloud' as const;
  readonly api = true as const;
  /** The supported API wire formats carry image blocks alongside user text. */
  readonly imageInput = true;

  get pdfInput(): boolean {
    return this.id === 'anthropic' || this.id === 'openai';
  }
  #dependencies: ApiProviderOptions;
  #hasKey: { at: number; value: boolean } | null = null;
  #catalog: { expires: number; models: ModelInfo[]; failed: boolean } | null = null;
  #catalogRefresh: Promise<ModelInfo[]> | null = null;
  #catalogController = new AbortController();

  get catalogError(): string | undefined {
    return this.#catalog?.failed ? `Could not refresh the ${this.label} model list. Retry shortly.` : undefined;
  }

  constructor(dependencies: ApiProviderOptions) {
    this.#dependencies = dependencies;
    this.id = dependencies.preset.id;
    this.label = dependencies.preset.label;
  }

  /** A key was just saved or removed: check again on the next look instead of after the cache expires. */
  forgetKeyCache(): void {
    this.#hasKey = null;
    this.#catalogController.abort();
    this.#catalogController = new AbortController();
    this.#catalogRefresh = null;
    this.#catalog = null;
  }

  async models(): Promise<ModelInfo[]> {
    const { preset, secrets, extraModels } = this.#dependencies;

    if (!this.#hasKey || Date.now() - this.#hasKey.at > KEY_TTL_MS) {
      this.#hasKey = { at: Date.now(), value: await secrets.has(preset.key) };
    }

    if (!this.#hasKey.value) return [];

    const knownModels = [...preset.models, ...(await this.#catalogModels()), ...(extraModels ?? []).map(extraModel)];
    // The first model with an id wins: the preset knows its efforts best.
    return [...Map.groupBy(knownModels, (model) => model.id).values()].flatMap((sameId) => sameId.slice(0, 1));
  }

  async #catalogModels(): Promise<ModelInfo[]> {
    if (!this.#dependencies.preset.modelCatalog) return [];
    if (this.#catalog && Date.now() < this.#catalog.expires) return this.#catalog.models;
    if (this.#catalogRefresh) return this.#catalogRefresh;

    const { signal } = this.#catalogController;
    this.#catalogRefresh = this.#refreshCatalog(signal);

    try {
      return await this.#catalogRefresh;
    } finally {
      if (!signal.aborted) this.#catalogRefresh = null;
    }
  }

  async #refreshCatalog(signal: AbortSignal): Promise<ModelInfo[]> {
    const { preset, secrets } = this.#dependencies;

    try {
      if (signal.aborted) return [];

      const key = await secrets.get(preset.key);
      if (!key || !preset.modelCatalog) return [];

      const models = await preset.modelCatalog.listModels(key, signal, await this.#dependencies.catalogTimeout?.());
      if (signal.aborted) return [];
      if (!models.length) throw new Error('No compatible models in catalog.');

      this.#catalog = { expires: Date.now() + CATALOG_TTL_MS, models, failed: false };
      return models;
    } catch {
      if (signal.aborted) return [];

      return this.#failedRefresh();
    }
  }
  #failedRefresh(): ModelInfo[] {
    const models = this.#catalog?.models ?? [];
    this.#catalog = { expires: Date.now() + RETRY_MS, models, failed: true };
    return models;
  }

  async consult({ model, question, signal, limits, notice }: ConsultRequest): Promise<string> {
    const { preset, secrets } = this.#dependencies;
    const apiKey = await secrets.get(preset.key);
    if (!apiKey) throw new Error(`No API key for ${preset.label}.`);

    const conversationSession = preset.protocolAdapter({
      ...requestDefaults(preset, apiKey),
      model,
      effort: 'auto',
      retries: limits?.retryAttempts,
      onRetry: notice,
      system: CONSULT_PROMPT,
      messages: [{ role: 'user', text: question }],
      tools: [],
      signal: signal ?? new AbortController().signal,
    });
    let replyText = '';
    const responseStep = await conversationSession.step({
      text: (textDelta) => (replyText += textDelta),
      thinking: () => undefined,
    });

    if (responseStep.stop === 'refusal') {
      throw new Error(responseStep.notice ?? `${preset.label} declined this question.`);
    }

    return replyText;
  }

  async runTurn(turnRequest: TurnRequest): Promise<TurnResult> {
    const { preset, secrets, runner } = this.#dependencies;
    const turnInfo = turnInfoFor(this, turnRequest);
    const usage = { inputTokens: 0, outputTokens: 0 };

    try {
      const apiKey = await secrets.get(preset.key);

      if (!apiKey) {
        return { stopReason: 'error', error: `No API key for ${preset.label}. See: node bin/logseq-ai-bridge.ts keys` };
      }

      const session = await this.#openSession(turnRequest, turnInfo, apiKey);

      const runTool = async ({ id, name, arguments: toolArguments }: ApiToolCall): Promise<ApiToolResult> => {
        const { text, isError } = await runner.call(name, toolArguments, turnInfo);
        return { id, name, text, isError };
      };

      const onStep = ({ inputTokens, outputTokens }: ApiResponseStep): void => {
        usage.inputTokens += inputTokens;
        usage.outputTokens += outputTokens;
      };

      await runToolLoop({ session, runTool, onStep, request: turnRequest, providerId: this.id });
      return { stopReason: 'end', usage };
    } catch (error) {
      if (turnRequest.signal.aborted || error instanceof LimitDeclined) return { stopReason: 'cancelled', usage };

      return { stopReason: 'error', usage, error: (error as Error).message };
    }
  }

  async preview(request: TurnRequest) {
    return (await this.#prepare(request, turnInfoFor(this, request))).view;
  }

  async #prepare(request: TurnRequest, info: TurnInfo) {
    const { runner, renderContext, systemPrompt } = this.#dependencies;
    const tools = await runner.toolsFor(this.locality, request.mode);
    const { system, preface, view, passages } = compose(request, info, {
      attached: await renderAttachedNotes(request, info, renderContext),
      base: await systemPrompt(info),
      today: formatTodayLine(new Date(), WEB_SEARCH_OFF),
      tools: JSON.stringify(tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))),
    });
    const messages = request.messages.map((message, i) =>
      requestMessage(message, this.pdfInput, i === request.messages.length - 1 ? preface : ''),
    );

    for (const message of messages.slice(0, -1)) {
      view.sections.push({ label: `History · ${message.role}`, text: message.text });
    }

    return { system, messages, tools, view, passages };
  }

  async #openSession(turnRequest: TurnRequest, turnInfo: TurnInfo, apiKey: string): Promise<ApiConversationSession> {
    const { preset } = this.#dependencies;
    const { model, effort, signal } = turnRequest;
    const { system, messages, tools, view, passages } = await this.#prepare(turnRequest, turnInfo);
    Object.assign(turnInfo, { passages });
    turnRequest.capture?.(view);
    return preset.protocolAdapter({
      ...requestDefaults(preset, apiKey),
      askLimit: turnRequest.askLimit,
      retries: turnRequest.limits?.retryAttempts,
      onRetry: (message) => turnRequest.emit({ type: 'notice', message, code: 'provider.retry' }),
      model,
      effort,
      system,
      messages,
      tools,
      signal,
      ...(preset.sendEffort ? { sendEffort: true } : {}),
    });
  }
}

/** What every request to this provider carries, whatever it asks. */
function requestDefaults({ label, url, extraBody, namedResults }: ApiPreset, key: string) {
  return {
    label,
    url,
    key,
    ...(extraBody ? { extraBody } : {}),
    ...(namedResults ? { namedResults: true } : {}),
  };
}

function requestMessage(
  message: StoredMessage,
  acceptsPdf: boolean,
  preface = '',
): ApiRequestOptions['messages'][number] {
  const images = messageImages(message);
  const pdfs = acceptsPdf ? message.parts.filter((item) => item.type === 'pdf') : [];
  return {
    role: message.role,
    text: `${preface}${messageText(message)}`,
    ...(images.length > 0 ? { images } : {}),
    ...(pdfs.length ? { pdfs } : {}),
  };
}

/** A model id from the config, newer than the built-in list: nothing is known about its efforts. */
function extraModel(modelId: string): ModelInfo {
  return { id: modelId, label: modelId, efforts: AUTO_EFFORT_ONLY };
}
