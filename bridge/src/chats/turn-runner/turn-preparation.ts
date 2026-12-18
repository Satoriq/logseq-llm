import { WORK_DEFAULTS } from '../../../../core/src/contracts/work-limits.ts';
import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';
import type { ModelInfo, Provider } from '../../providers/provider-types.ts';
import { TurnError } from './turn-error.ts';
import type { PreparedTurn, StartTurnInput } from './types.ts';

/** Checks a request against what its provider can do, before anything is stored or queued. */
export async function prepareTurn(
  provider: Provider,
  input: StartTurnInput,
  limits = WORK_DEFAULTS,
): Promise<PreparedTurn> {
  checkCount(input, limits);
  const availableModels = await provider.models();
  const options = input.options ?? {};
  const selectedModel = selectModel(provider, availableModels, input.model);
  const web = input.web === true;
  if (web && !provider.webSearch) throw badRequest(`web search isn't available for ${provider.label}`);

  if (!selectedModel.efforts.includes(input.effort)) {
    throw modelError(provider, `effort "${input.effort}" is not supported by ${selectedModel.id}`);
  }

  if (options.fallback !== undefined && !availableModels.some((model) => model.id === options.fallback)) {
    throw modelError(provider, `unknown backup model "${options.fallback}" for provider "${provider.id}"`);
  }

  checkAttachments(provider, input);

  return {
    limits,
    contextWindowTokens: selectedModel.contextWindowTokens,
    provider,
    modelId: selectedModel.id,
    web,
    options,
  };
}

function selectModel(provider: Provider, models: readonly ModelInfo[], requested: string | undefined): ModelInfo {
  const selected = models.find((model) => model.id === (requested ?? models[0]?.id));
  if (!selected) throw modelError(provider, `unknown model "${requested ?? ''}" for provider "${provider.id}"`);

  return selected;
}

function modelError(provider: Provider, message: string): TurnError {
  return provider.catalogError ? new TurnError(HTTP_STATUS.badGateway, provider.catalogError) : badRequest(message);
}

function checkAttachments(provider: Provider, input: StartTurnInput): void {
  if (!provider.pdfInput && input.attachments?.some((item) => item.type === 'pdf')) {
    throw badRequest(`${provider.label} cannot receive PDFs directly. Update the panel or attach page images.`);
  }

  if (input.attachments?.some((item) => item.type === 'image') && provider.imageInput !== true) {
    throw badRequest(
      `${provider.label} cannot receive image attachments. Choose Codex, Ollama, or a vision-capable API model.`,
    );
  }
}

function badRequest(message: string): TurnError {
  return new TurnError(HTTP_STATUS.badRequest, message);
}

function checkCount(input: StartTurnInput, limits: typeof WORK_DEFAULTS): void {
  const count = input.contextItems?.length ?? input.contextUuids.length;

  if (limits.contextItems && count > limits.contextItems) {
    throw badRequest(
      `Selected ${count} items. Increase the ${limits.contextItems} item limit in Settings or attach fewer notes.`,
    );
  }
}
