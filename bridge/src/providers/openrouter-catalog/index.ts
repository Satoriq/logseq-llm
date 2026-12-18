import { catalogPage } from '../catalog-request.ts';
import type { Effort, ModelInfo } from '../provider-types.ts';
import type { CatalogModel, CatalogReasoning, ModelCatalog } from './types.ts';
import { readList, readRecord, readText } from '../../../../core/src/shared/field-readers.ts';
import { displayLabel } from '../catalog-label.ts';

export type { ModelCatalog } from './types.ts';

/** The fixed public catalog endpoint. It is deliberately not configurable beside an API key. */
export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';

const CATALOG_TIMEOUT_MS = 10_000;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
const OPENROUTER_EFFORTS = new Set<Effort>(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

/** OpenRouter calls disabled reasoning "none"; the picker calls it "Off" everywhere else. */
function effortsFromReasoning(reasoning: unknown): Effort[] {
  const advertisedEfforts =
    reasoning && typeof reasoning === 'object' ? stringList((reasoning as CatalogReasoning).supported_efforts) : [];
  const efforts: Effort[] = ['auto'];

  for (const advertisedEffort of advertisedEfforts) {
    const effort = advertisedEffort === 'none' || advertisedEffort === 'off' ? 'off' : advertisedEffort;

    if ((effort === 'off' || OPENROUTER_EFFORTS.has(effort as Effort)) && !efforts.includes(effort as Effort)) {
      efforts.push(effort as Effort);
    }
  }

  return efforts;
}

/**
 * Keeps only choices that this bridge can actually run: text in/out, Chat Completions and native
 * function tools. The response is remote input even though the endpoint is fixed, so IDs and
 * labels are checked before they reach the picker.
 */
export function modelsFromOpenRouterCatalog(catalogResponse: unknown): ModelInfo[] {
  const modelsById = new Map<string, ModelInfo>();

  for (const catalogEntry of readList(readRecord(catalogResponse).data)) {
    const catalogModel = readRecord(catalogEntry) as CatalogModel;
    const modelId = readText(catalogModel.id) ?? '';
    if (modelsById.has(modelId) || !MODEL_ID.test(modelId) || !canRun(catalogModel)) continue;

    modelsById.set(modelId, {
      id: modelId,
      label: displayLabel(catalogModel.name, modelId),
      efforts: effortsFromReasoning(catalogModel.reasoning),
    });
  }

  return [...modelsById.values()];
}

function canRun({ architecture, supported_parameters: parameters, endpoints }: CatalogModel): boolean {
  return (
    stringList(architecture?.input_modalities).includes('text') &&
    stringList(architecture?.output_modalities).includes('text') &&
    stringList(parameters).includes('tools') &&
    stringList(endpoints).includes('/api/v1/chat/completions')
  );
}

/** Reads OpenRouter's catalog with a bounded response and never includes a key in an error. */
export class OpenRouterModelCatalog implements ModelCatalog {
  #url: string;

  constructor(url = OPENROUTER_MODELS_URL) {
    this.#url = url;
  }

  async listModels(apiKey: string, signal: AbortSignal, timeoutMs = CATALOG_TIMEOUT_MS): Promise<ModelInfo[]> {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    const page = await catalogPage(this.#url, { authorization: `Bearer ${apiKey}` }, deadline);
    return modelsFromOpenRouterCatalog(page);
  }
}
