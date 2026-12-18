import { isEffort } from '../provider-utils.ts';
import type { Effort } from '../provider-types.ts';
import type { OllamaShow } from './types.ts';

const CLOUD_MODEL_SUFFIX = /[:-]cloud$/i;

/** gemma4:cloud, gemma4:31b-cloud: these run on Ollama's servers, so they're never offered. */
export function isCloudModel(name: string): boolean {
  return CLOUD_MODEL_SUFFIX.test(name);
}

/**
 * A model the panel can chat with: it generates text and calls tools. Embedding models can claim
 * `tools` too (qwen3-embedding inherits Qwen3's chat template, Ollama 0.40), but lack `completion`.
 */
export function isChatModel(show: OllamaShow): boolean {
  const capabilities = show.capabilities ?? [];
  return capabilities.includes('completion') && capabilities.includes('tools') && !capabilities.includes('embedding');
}

/** The picker's levels for a model, and the named levels it accepts as `think`. */
export function effortsFor(show: OllamaShow): { efforts: Effort[]; levels: string[] } {
  if (!show.capabilities?.includes('thinking')) return { efforts: ['auto'], levels: [] };

  const values = show.thinking?.values ?? [true, false];
  const levels = values.filter(
    (candidateEffort): candidateEffort is Effort =>
      isEffort(candidateEffort) && candidateEffort !== 'auto' && candidateEffort !== 'off',
  );
  const efforts: Effort[] = ['auto'];
  if (values.includes(false)) efforts.push('off');

  efforts.push(...levels);
  // A model that thinks or doesn't: "high" just means on.
  if (levels.length === 0 && values.includes(true)) efforts.push('high');

  return { efforts, levels };
}

/** The `think` value of a request: undefined leaves the choice to the model. */
export function thinkFor(effort: Effort, levels: string[]): boolean | string | undefined {
  if (effort === 'auto') return undefined;
  if (effort === 'off') return false;

  return levels.includes(effort) ? effort : true;
}
