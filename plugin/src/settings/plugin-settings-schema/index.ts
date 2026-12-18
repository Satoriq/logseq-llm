import { workLimitSettings } from './work-limits.ts';
import type { SettingSchemaDesc } from '@logseq/libs/dist/LSPlugin';
import type { Effort, ModelInfo, PrivacyLists, ProviderInfo } from '../../contracts/plugin-contracts';
import type { GlobalSettings, ModelPick, SettingsChanges } from './types';
import {
  DEFAULT_EFFORT_CHOICES,
  MEMORY_SAVING_SETTINGS,
  MEMORY_WORD_SETTINGS,
} from './plugin-settings-schema-constants.ts';
import {
  aiMentionSettings,
  appearanceSettings,
  approvalSettings,
  keyboardSettings,
  memorySettings,
  modelSettings,
  settingHeading,
} from './settings-sections.ts';
import { SETTING_TEXT } from './settings-text-constants.ts';
import { voiceSettingsSchema } from './voice-settings.ts';
import { DEFAULT_MEMORY_WORDS } from '../../../../core/src/memory/memory-page.ts';

const NATIVE_PROVIDER_ID = 'native-huggingface';
const PARENTHETICAL = /\s*\([^)]*\)/g;

export type { GlobalSettings, ModelPick, SettingsChanges } from './types';
export {
  AI_MODEL_KEY,
  AI_WEB_KEY,
  OFF,
  DEFAULT_EFFORT_CHOICES,
  DEFAULT_MEMORY_WORDS_LABEL,
  MEMORY_SAVING_SETTINGS,
  MEMORY_WORD_SETTINGS,
  PRIVACY_LEVELS,
} from './plugin-settings-schema-constants.ts';
export {
  speechModelIdForSetting,
  speechReleaseDelayForSetting,
  VOICE_RELEASE_SETTINGS,
  VOICE_SETTING_KEY,
} from './voice-settings.ts';

/**
 * What goes on Logseq's own settings page for this plugin. Its lists can only hold plain text, so a
 * model is shown as "Claude · Opus 5.5" and turned back into its ids here. No Logseq calls in this
 * file, so it can be tested on its own.
 */

export function effortForSetting(label: string | undefined): Effort {
  return DEFAULT_EFFORT_CHOICES.find((choice) => choice.label === label)?.effort ?? 'auto';
}

export function memoryWordsForSetting(label: string | undefined): number {
  return MEMORY_WORD_SETTINGS.find((choice) => choice.label === label)?.words ?? DEFAULT_MEMORY_WORDS;
}

/** Only an explicit "Always ask" turns automatic saving off. */
export function memoryAutoForSetting(label: string | undefined): boolean {
  return label !== MEMORY_SAVING_SETTINGS.ask;
}

/** bridge-service-card puts the Bridge's one-click buttons under this heading. */
export const BRIDGE_SERVICE_KEY = 'headingBridge';

/** api-key-settings puts the key fields under this heading; a key is never a Logseq setting. */
export const API_KEYS_KEY = 'headingApiKeys';

/** native-model-settings puts the model checklist and the note-search card under this heading. */
export const NATIVE_MODELS_HEADING_KEY = 'headingNativeQwen';

/** That page can't show a list of pills, so native-privacy-settings.ts puts one under this heading. */
export const PRIVACY_KEY = 'headingPrivacy';

export function addPill(list: readonly string[], text: string): string[] {
  const pill = text.trim();
  return pill === '' || list.some((existingPill) => existingPill.toLowerCase() === pill.toLowerCase())
    ? [...list]
    : [...list, pill];
}

/** With #private off the lists, notes with that tag are open to cloud models. */
export function privateIsOff(lists: PrivacyLists): boolean {
  return ![...lists.local, ...lists.none].some((privacyRule) => privacyRule.toLowerCase() === '#private');
}

/** "Claude (Pro, claude CLI)" → "Claude". */
export function shortLabel(provider: ProviderInfo): string {
  return provider.label.replace(PARENTHETICAL, '');
}

function modelLabel(provider: ProviderInfo, model: ModelInfo): string {
  return `${shortLabel(provider)} · ${model.label}`;
}

/** The echo provider is for testing the plumbing, so it stays out of these. */
function allModels(providers: ProviderInfo[]): { label: string; pick: ModelPick }[] {
  return providers
    .filter((provider) => provider.id !== 'echo')
    .flatMap((provider) =>
      provider.models.map((model) => ({
        label: modelLabel(provider, model),
        pick: { provider: provider.id, model: model.id },
      })),
    );
}

export function labelFor(providers: ProviderInfo[], pick: ModelPick | null | undefined): string | null {
  return (
    allModels(providers).find(
      (modelOption) => modelOption.pick.provider === pick?.provider && modelOption.pick.model === pick?.model,
    )?.label ?? null
  );
}

export function pickFor(providers: ProviderInfo[], label: string | undefined): ModelPick | null {
  return allModels(providers).find((modelOption) => modelOption.label === label)?.pick ?? null;
}

/** First on the page, right above the Bridge's URL and token. */
export function bridgeServiceHeading(): SettingSchemaDesc {
  return settingHeading(BRIDGE_SERVICE_KEY, SETTING_TEXT.bridgeService);
}

export function globalSchema(providers: ProviderInfo[], panel: SettingSchemaDesc[] = []): SettingSchemaDesc[] {
  const labelsOf = (list: ProviderInfo[]): string[] => allModels(list).map((modelOption) => modelOption.label);
  const models = labelsOf(providers);
  const nativeModels = labelsOf(providers.filter((provider) => provider.id === NATIVE_PROVIDER_ID));
  const bridgeModels = labelsOf(providers.filter((provider) => provider.id !== NATIVE_PROVIDER_ID));
  const hasBridgeModels = bridgeModels.length > 0;

  return [
    settingHeading(API_KEYS_KEY, SETTING_TEXT.apiKeys),
    settingHeading(NATIVE_MODELS_HEADING_KEY, SETTING_TEXT.nativeModels),
    ...(models.length > 0 ? modelSettings(models) : []),
    settingHeading('headingAiTag', ['AI writing', '']),
    {
      key: 'aiTagEnabled',
      type: 'boolean',
      default: true,
      title: 'Add #ai to blocks and pages',
      description: 'Tag new pages and blocks the Bridge writes or edits. Nested blocks inherit the tag. Turning this off leaves existing tags in place.',
    },
    ...approvalSettings(),
    ...aiMentionSettings(nativeModels, bridgeModels),
    settingHeading(PRIVACY_KEY, SETTING_TEXT.privacy),
    ...(hasBridgeModels ? memorySettings() : []),
    ...voiceSettingsSchema(),
    ...keyboardSettings(),
    ...appearanceSettings(panel),
    ...workLimitSettings(),
  ];
}

/**
 * What you changed on that page, against what it last showed. Only the default
 * model needs acting on; the other settings are read where they are used.
 */
export function settingsChanges(
  nextSettings: GlobalSettings,
  shownSettings: GlobalSettings,
  providers: ProviderInfo[],
): SettingsChanges {
  const defaultModel =
    nextSettings.defaultModel !== shownSettings.defaultModel ? pickFor(providers, nextSettings.defaultModel) : null;
  return defaultModel ? { defaultModel } : {};
}
