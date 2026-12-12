import type { SettingSchemaDesc } from '@logseq/libs/dist/LSPlugin';
import type { Effort, ModelInfo, PrivacyLevel, PrivacyLists, ProviderInfo } from '../../contracts/plugin-contracts';
import type { GlobalSettings, ModelPick, SettingsChanges } from './types';

export type { GlobalSettings, ModelPick, SettingsChanges } from './types';

/**
 * What goes on Logseq's own settings page for this plugin. Its lists can only hold plain text, so a
 * model is shown as "Claude · Opus 5.5" and turned back into its ids here. No Logseq calls in this
 * file, so it can be tested on its own.
 */

export const OFF = 'Off';

/** The effort a new chat starts at. A model that doesn't offer it starts at Auto. */
export const DEFAULT_EFFORT_CHOICES: { label: string; effort: Effort }[] = [
  { label: 'Auto', effort: 'auto' },
  { label: 'Off', effort: 'off' },
  { label: 'Low', effort: 'low' },
  { label: 'Medium', effort: 'medium' },
  { label: 'High', effort: 'high' },
  { label: 'Extra high', effort: 'xhigh' },
  { label: 'Max', effort: 'max' },
];

export function effortForSetting(label: string | undefined): Effort {
  return DEFAULT_EFFORT_CHOICES.find((choice) => choice.label === label)?.effort ?? 'auto';
}

/** "Memory sent with each message": words of the AI Memory page; Off sends none. 1,000 is the Bridge's default. */
export const MEMORY_WORD_SETTINGS: { label: string; words: number }[] = [
  { label: 'Off', words: 0 },
  { label: '250 words', words: 250 },
  { label: '500 words', words: 500 },
  { label: '1,000 words', words: 1_000 },
  { label: '2,000 words', words: 2_000 },
];
export const DEFAULT_MEMORY_WORDS_LABEL = '1,000 words';

export function memoryWordsForSetting(label: string | undefined): number {
  return MEMORY_WORD_SETTINGS.find((choice) => choice.label === label)?.words ?? 1_000;
}

/** The @ai settings were named for the Bridge's worker; these are their names on the settings page now. */
export const AI_MODEL_KEY = 'aiModel';
export const AI_WEB_KEY = 'aiWebSearch';

/** api-key-settings.ts puts the key fields under this heading; a key is never a Logseq setting. */
export const API_KEYS_KEY = 'headingApiKeys';

/** That page can't show a list of pills, so native-privacy-settings.ts puts one under this heading. */
export const PRIVACY_KEY = 'headingPrivacy';

export const PRIVACY_LEVELS: { id: PrivacyLevel; label: string; hint: string }[] = [
  { id: 'local', label: 'Local models only', hint: "Cloud models can't read what matches." },
  { id: 'cloud', label: 'Cloud models', hint: 'Empty, cloud models read everything the other lists allow. With rules here, they read only what matches, and the rest stays local.' },
  { id: 'none', label: 'No model', hint: 'No model can read what matches, local or cloud.' },
];

export function addPill(list: readonly string[], text: string): string[] {
  const pill = text.trim();
  return pill === '' || list.some((existingPill) => existingPill.toLowerCase() === pill.toLowerCase()) ? [...list] : [...list, pill];
}

/** With #private off the lists, notes with that tag are open to cloud models. */
export function privateIsOff(lists: PrivacyLists): boolean {
  return ![...lists.local, ...lists.none].some((privacyRule) => privacyRule.toLowerCase() === '#private');
}

/** "Claude (Pro, claude CLI)" → "Claude". */
export function shortLabel(provider: ProviderInfo): string {
  return provider.label.replace(/\s*\([^)]*\)/g, '');
}

function modelLabel(provider: ProviderInfo, model: ModelInfo): string {
  return `${shortLabel(provider)} · ${model.label}`;
}

/** The echo provider is for testing the plumbing, so it stays out of these. */
function allModels(providers: ProviderInfo[]): { label: string; pick: ModelPick }[] {
  return providers.filter((provider) => provider.id !== 'echo').flatMap((provider) => provider.models.map((model) => ({ label: modelLabel(provider, model), pick: { provider: provider.id, model: model.id } })));
}

export function labelFor(providers: ProviderInfo[], pick: ModelPick | null | undefined): string | null {
  return allModels(providers).find((modelOption) => modelOption.pick.provider === pick?.provider && modelOption.pick.model === pick?.model)?.label ?? null;
}

export function pickFor(providers: ProviderInfo[], label: string | undefined): ModelPick | null {
  return allModels(providers).find((modelOption) => modelOption.label === label)?.pick ?? null;
}

const enumSetting = (key: string, title: string, description: string, choices: string[]): SettingSchemaDesc => ({ key, type: 'enum', enumChoices: choices, enumPicker: 'select', default: choices[0] ?? '', title, description });

const settingHeading = (key: string, title: string, description = ''): SettingSchemaDesc => ({ key, type: 'heading', default: null, title, description });
const textSetting = (key: string, title: string, description: string, fallback = ''): SettingSchemaDesc => ({ key, type: 'string', default: fallback, title, description });

/** Without the bridge there are no models to list, so only the rest shows. */
export function globalSchema(providers: ProviderInfo[]): SettingSchemaDesc[] {
  const models = allModels(providers).map((modelOption) => modelOption.label);
  const nativeModels = allModels(providers.filter((provider) => provider.id === 'native-huggingface')).map((modelOption) => modelOption.label);
  const bridgeModels = allModels(providers.filter((provider) => provider.id !== 'native-huggingface')).map((modelOption) => modelOption.label);
  // The first choice is the default: a local model, or Off. Never a cloud model by default.
  const aiChoices = nativeModels.length > 0 ? [...nativeModels, ...bridgeModels, OFF] : [OFF, ...bridgeModels];
  const keyboardShortcutSetting = (key: string, fallback: string, title: string): SettingSchemaDesc => ({ key, type: 'string', default: fallback, title, description: 'While you are in the chat. Write it like Cmd+Q, Cmd+Shift+J or Alt+1.' });
  const hasModels = models.length > 0;
  return [
    settingHeading('headingAppearance', 'Appearance'),
    enumSetting('activityDetail', 'Activity detail', 'Summary opens the current safe-action group and folds it when work moves on. Detailed shows every safe tool step. Raw reasoning is never shown.', ['summary', 'detailed']),
    textSetting('appearanceFont', 'Chat font family', 'Optional CSS font family or stack, for example Inter, ui-monospace, or "IBM Plex Sans", sans-serif. Installed fonts cannot be listed reliably by browsers, so type the name you want.'),
    textSetting('appearanceSize', 'Chat font size (px)', '10–32. The default is 14.', '14'),
    settingHeading('headingLightColours', 'Light mode colours', 'Optional hexadecimal colours. Leave a field blank to keep the tuned default.'),
    textSetting('appearanceLightBackground', 'Background', 'For example #f4f3ef.'),
    textSetting('appearanceLightText', 'Text', 'For example #18181b.'),
    settingHeading('headingDarkColours', 'Dark mode colours', 'Optional hexadecimal colours. Leave a field blank to keep the tuned default.'),
    textSetting('appearanceDarkBackground', 'Background', 'For example #111111.'),
    textSetting('appearanceDarkText', 'Text', 'For example #f4f4f5.'),
    ...(hasModels
      ? [
          settingHeading('headingModels', 'Models'),
          enumSetting('defaultModel', 'Default model', 'New chats start on this model. In a chat, the list under the box changes that chat only.', models),
          enumSetting('defaultEffort', 'Default effort', 'How hard new chats think, when their model offers that level; otherwise they start at Auto. In a chat, Effort under the box changes that chat only.', DEFAULT_EFFORT_CHOICES.map((choice) => choice.label)),
        ]
      : []),
    settingHeading('headingNativeQwen', 'Browser-local Hugging Face models', 'These run inside Logseq on this Mac and never use the Bridge or a cloud model. Tick the chat models you want; each downloads once and is checked against its pinned fingerprint. The note-search card builds the index that chats search.'),
    settingHeading('headingWorker', '@ai in your notes', 'Add @ai to a request in a block or comment. It answers below that note in the background, without opening the panel. Claude, Codex and Ollama (through the Bridge) can also change notes: add, edit, tag, move or delete blocks and pages, each change waiting on a card in the Inbox until you approve it. Browser-local models only answer for now.'),
    ...(aiChoices.length > 1 ? [enumSetting(AI_MODEL_KEY, 'Default @ai model', 'Who answers @ai notes. Browser-local models run on this Mac. Claude, Codex and the other Bridge models need the Bridge running, and never get a note that only local models may read: that note gets no answer, and the Inbox says why. Off stops @ai.', aiChoices)] : []),
    ...(bridgeModels.length > 0 ? [{ key: AI_WEB_KEY, type: 'boolean' as const, default: false, title: '@ai web search', description: 'Claude and Codex may search the web when they answer @ai. Browser-local models never search the web.' }] : []),
    ...(bridgeModels.length > 0
      ? [
          settingHeading('headingMemory', 'Memory', 'Lasting facts about you on the Logseq page "AI Memory": your preferences, corrections, people and projects. The AI proposes one on a card and saves it only when you approve. Claude, Codex, Ollama and API models get them with every message; browser-local models don\'t use memory yet.'),
          {
            ...enumSetting('memoryWords', 'Memory sent with each message', 'How much of the AI Memory page goes with every message, in whole memories (a memory is usually 5–15 words). The rest stays on the page, and the AI can read it when it needs to. Off sends none of it.', MEMORY_WORD_SETTINGS.map((choice) => choice.label)),
            default: DEFAULT_MEMORY_WORDS_LABEL,
          },
        ]
      : []),
    settingHeading(API_KEYS_KEY, 'API keys', 'Use a model company directly with your own key, paid to that company rather than from your Claude or ChatGPT plan. The Bridge keeps each key in your Mac\'s Keychain, never in these settings or your graph. A provider appears in the Model menu once it has a key.'),
    settingHeading(PRIVACY_KEY, 'Privacy rules', 'Local models can mark a page #private, ai-access:: local-only or ai-access:: none when you ask. Each one shows a card, and only you can undo it. If a note matches more than one list below, the strictest wins.'),
    settingHeading('headingKeys', 'Keyboard'),
    keyboardShortcutSetting('keyNewChat', 'Cmd+T', 'New chat'),
    keyboardShortcutSetting('keyPrevTab', 'Cmd+Q', 'Tab to the left'),
    keyboardShortcutSetting('keyNextTab', 'Cmd+E', 'Tab to the right'),
    keyboardShortcutSetting('keyCloseTab', 'Cmd+W', 'Close tab'),
  ];
}

/**
 * What you changed on that page, against what it last showed. Only the default
 * model needs acting on; the other settings are read where they are used.
 */
export function settingsChanges(nextSettings: GlobalSettings, shownSettings: GlobalSettings, providers: ProviderInfo[]): SettingsChanges {
  const defaultModel = nextSettings.defaultModel !== shownSettings.defaultModel ? pickFor(providers, nextSettings.defaultModel) : null;
  return defaultModel ? { defaultModel } : {};
}
