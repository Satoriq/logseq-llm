import { readList, readRecord, readText } from '../../../../core/src/shared/field-readers.ts';
import type { Effort, ModelInfo } from '../provider-types.ts';
import { CODEX_DEFAULT_MODEL } from './codex-cli-provider-constants.ts';
import type { CatalogLevel, CatalogModel } from './types.ts';

const MAX_MODEL_LABEL_CHARS = 80;
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/;
const CODEX_EFFORTS: ReadonlySet<unknown> = new Set<Effort>(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);

/**
 * Keep only display-safe, executable choices. `debug models --bundled` is part of the installed
 * CLI, so it cannot be changed by a project or by the ignored user config used for bridge turns.
 */
export function modelsFromCatalog(catalogJson: string): ModelInfo[] {
  const modelsById = new Map<string, ModelInfo>();

  for (const catalogEntry of catalogEntries(catalogJson)) {
    const { slug, visibility, display_name: name, supported_reasoning_levels: levels } = catalogEntry;
    if (visibility !== 'list' || typeof slug !== 'string' || !MODEL_ID.test(slug) || modelsById.has(slug)) continue;

    const window = catalogEntry.context_window;
    modelsById.set(slug, {
      id: slug,
      label: modelLabel(name) ?? slug,
      efforts: effortsFrom(levels),
      ...(typeof window === 'number' && Number.isSafeInteger(window) && window > 0
        ? { contextWindowTokens: window }
        : {}),
    });
  }

  return [...modelsById.values()];
}

function catalogEntries(catalogJson: string): CatalogModel[] {
  try {
    return readList(readRecord(JSON.parse(catalogJson)).models).map(readRecord);
  } catch {
    return [];
  }
}

function modelLabel(name: unknown): string | undefined {
  const label = readText(name)?.trim();
  return label && label.length <= MAX_MODEL_LABEL_CHARS ? label : undefined;
}

function effortsFrom(reasoningLevels: unknown): Effort[] {
  const efforts = new Set<Effort>(['auto']);

  for (const level of readList(reasoningLevels)) {
    const { effort } = readRecord(level) as CatalogLevel;
    if (effort === 'none') efforts.add('off');
    if (CODEX_EFFORTS.has(effort)) efforts.add(effort as Effort);
  }

  return [...efforts];
}

/** "Automatic", which takes every effort that one of the listed models takes. */
export function defaultModelFor(modelCatalog: readonly ModelInfo[]): ModelInfo {
  const efforts = new Set<Effort>(['auto', ...modelCatalog.flatMap((model) => model.efforts)]);
  return { ...CODEX_DEFAULT_MODEL, efforts: [...efforts] };
}
