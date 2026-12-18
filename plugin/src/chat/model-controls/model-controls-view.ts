import type { AutoApprove, Effort, ModelChoice, ModelInfo, ProviderInfo } from '../../contracts/plugin-contracts';
import { MODEL_CONTROLS_TEXT } from './model-controls-constants.ts';

const TEXT = MODEL_CONTROLS_TEXT;
const CLI_PROVIDER = /^(?:claude|codex)$/iu;

export type ReviewMode = 'review' | 'additions' | 'custom';

export function findProvider(providers: readonly ProviderInfo[], id: string | undefined): ProviderInfo | undefined {
  return providers.find((provider) => provider.id === id);
}

export function findModel(providers: readonly ProviderInfo[], choice: ModelChoice | null): ModelInfo | undefined {
  return findProvider(providers, choice?.provider)?.models.find((model) => model.id === choice?.model);
}

/**
 * The wanted provider and model where they exist, otherwise the first ones offered. The provider is known even
 * when it has no model to choose, such as the browser engine before the first install.
 */
export function initialChoice(
  providers: readonly ProviderInfo[],
  wanted: ModelChoice,
): { providerId: string; choice: ModelChoice | null } {
  const provider = findProvider(providers, wanted.provider) ?? providers[0];
  const model = provider?.models.find((candidate) => candidate.id === wanted.model) ?? provider?.models[0];
  return {
    providerId: provider?.id ?? '',
    choice: provider && model ? { provider: provider.id, model: model.id } : null,
  };
}

/** The wanted effort if the model offers it, otherwise the model's first one. */
export function offeredEffort(model: ModelInfo | undefined, wanted: string | undefined): Effort {
  const offered: readonly Effort[] = model?.efforts ?? ['auto'];
  return offered.find((effort) => effort === wanted) ?? offered[0] ?? 'auto';
}

export function reviewMode(auto: AutoApprove): { label: string; value: ReviewMode } {
  const { writes, edits, deletes } = auto;
  if (!writes && !edits && !deletes) return { label: TEXT.permission.review, value: 'review' };
  if (writes && !edits && !deletes) return { label: TEXT.permission.additions, value: 'additions' };

  const label = writes && edits && deletes ? TEXT.permission.all : TEXT.permission.custom;
  return { label, value: 'custom' };
}

/** The approval pill. Automation that comes from the global setting, not from this chat, says so. */
export function permissionPill(
  chatAuto: AutoApprove | undefined,
  globalAuto: AutoApprove,
): { label: string; value: ReviewMode } {
  const mode = reviewMode(chatAuto ?? globalAuto);
  if (chatAuto || mode.value === 'review') return mode;

  return { ...mode, label: TEXT.permission.inherited(mode.label) };
}

export function engineLabel(isBrowserLocal: boolean, providerId: string): string {
  if (isBrowserLocal) return TEXT.engine.browserLocal;
  if (providerId === 'ollama') return TEXT.engine.ollama;

  return CLI_PROVIDER.test(providerId) ? TEXT.engine.cli : TEXT.engine.bridge;
}

export type WebSearchButton = { isAvailable: boolean; isOn: boolean; title: string; label: string };

/** The button stays visible, and says why, for a model that cannot search the web. */
export function webSearchButton(provider: ProviderInfo | undefined, isWanted: boolean): WebSearchButton {
  const name = provider?.label ?? TEXT.unknownModel;
  const { web } = TEXT;

  if (provider?.webSearch !== true) {
    return { isAvailable: false, isOn: false, title: web.unavailable(name), label: web.labelUnavailable(name) };
  }

  return isWanted
    ? { isAvailable: true, isOn: true, title: web.on(name), label: web.labelOn }
    : { isAvailable: true, isOn: false, title: web.off(name), label: web.labelOff };
}

/** The one model with a fast mode, as in bridge/src/providers/claude-cli-provider.ts. */
export function hasFastMode(choice: ModelChoice | null): boolean {
  return choice?.provider === 'claude' && choice.model === 'opus';
}
