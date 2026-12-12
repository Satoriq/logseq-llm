import type { Effort, ModelInfo } from '../provider-types.ts';
import type { CatalogModel, CatalogReasoning, ModelCatalog } from './types.ts';

export type { ModelCatalog } from './types.ts';

/** The fixed public catalog endpoint. It is deliberately not configurable beside an API key. */
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';

const CATALOG_TIMEOUT_MS = 10_000;
const MAX_CATALOG_BYTES = 10_000_000;
const MAX_LISTED_MODELS = 500;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const OPENROUTER_EFFORTS = new Set<Effort>(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function displayLabel(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmedValue = value.trim();
  return trimmedValue.length > 0 && trimmedValue.length <= 120 && !/[\u0000-\u001F\u007F]/.test(trimmedValue) ? trimmedValue : fallback;
}

/** OpenRouter calls disabled reasoning "none"; the picker calls it "Off" everywhere else. */
function effortsFromReasoning(reasoning: unknown): Effort[] {
  const advertisedEfforts = reasoning && typeof reasoning === 'object' ? stringList((reasoning as CatalogReasoning).supported_efforts) : [];
  const efforts: Effort[] = ['auto'];
  for (const advertisedEffort of advertisedEfforts) {
    const effort = advertisedEffort === 'none' || advertisedEffort === 'off' ? 'off' : advertisedEffort;
    if ((effort === 'off' || OPENROUTER_EFFORTS.has(effort as Effort)) && !efforts.includes(effort as Effort)) efforts.push(effort as Effort);
  }
  return efforts;
}

/**
 * Keeps only choices that this bridge can actually run: text in/out, Chat Completions and native
 * function tools. The response is remote input even though the endpoint is fixed, so IDs and
 * labels are checked before they reach the picker.
 */
export function modelsFromOpenRouterCatalog(catalogResponse: unknown): ModelInfo[] {
  if (!catalogResponse || typeof catalogResponse !== 'object') return [];
  const catalogData = (catalogResponse as { data?: unknown }).data;
  if (!Array.isArray(catalogData)) return [];
  const seenModelIds = new Set<string>();
  const listedModels: ModelInfo[] = [];
  for (const catalogEntry of catalogData) {
    if (listedModels.length >= MAX_LISTED_MODELS || !catalogEntry || typeof catalogEntry !== 'object') continue;
    const catalogModel = catalogEntry as CatalogModel;
    const modelId = typeof catalogModel.id === 'string' ? catalogModel.id : '';
    const architecture = catalogModel.architecture;
    const inputModalities = stringList(architecture?.input_modalities);
    const outputModalities = stringList(architecture?.output_modalities);
    const supportedParameters = stringList(catalogModel.supported_parameters);
    const endpoints = stringList(catalogModel.endpoints);
    if (
      !MODEL_ID.test(modelId) ||
      seenModelIds.has(modelId) ||
      !inputModalities.includes('text') ||
      !outputModalities.includes('text') ||
      !supportedParameters.includes('tools') ||
      !endpoints.includes('/api/v1/chat/completions')
    ) {
      continue;
    }
    seenModelIds.add(modelId);
    listedModels.push({ id: modelId, label: displayLabel(catalogModel.name, modelId), efforts: effortsFromReasoning(catalogModel.reasoning) });
  }
  return listedModels;
}

/** Reads OpenRouter's catalog with a bounded response and never includes a key in an error. */
export class OpenRouterModelCatalog implements ModelCatalog {
  #url: string;

  constructor(url = OPENROUTER_MODELS_URL) {
    this.#url = url;
  }

  async listModels(apiKey: string, signal: AbortSignal): Promise<ModelInfo[]> {
    const response = await fetch(this.#url, { headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.any([signal, AbortSignal.timeout(CATALOG_TIMEOUT_MS)]) });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`OpenRouter model catalog is unavailable (status ${response.status}).`);
    }
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_CATALOG_BYTES) {
      await response.body?.cancel();
      throw new Error('OpenRouter model catalog is too large.');
    }
    const responseText = await response.text();
    if (responseText.length > MAX_CATALOG_BYTES) throw new Error('OpenRouter model catalog is too large.');
    try {
      return modelsFromOpenRouterCatalog(JSON.parse(responseText) as unknown);
    } catch {
      throw new Error('OpenRouter model catalog was not valid JSON.');
    }
  }
}
