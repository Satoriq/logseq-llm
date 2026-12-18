import type { ModelInfo } from '../provider-types.ts';

export type ModelCatalog = {
  listModels: (apiKey: string, signal: AbortSignal, timeoutMs?: number) => Promise<ModelInfo[]>;
};

export type CatalogArchitecture = { input_modalities?: unknown; output_modalities?: unknown };
export type CatalogReasoning = { supported_efforts?: unknown };
export type CatalogModel = {
  id?: unknown;
  name?: unknown;
  architecture?: CatalogArchitecture;
  supported_parameters?: unknown;
  endpoints?: unknown;
  reasoning?: CatalogReasoning;
};
