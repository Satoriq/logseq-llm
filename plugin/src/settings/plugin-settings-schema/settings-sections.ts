import { CHAT_APPROVAL_RULES } from '../approval-preferences.ts';
import type { SettingSchemaDesc } from '@logseq/libs/dist/LSPlugin';
import {
  AI_MODEL_KEY,
  AI_WEB_KEY,
  AI_WEB_SEARCH_TEXT,
  DEFAULT_EFFORT_CHOICES,
  DEFAULT_MEMORY_WORDS_LABEL,
  MEMORY_SAVING_SETTINGS,
  MEMORY_WORD_SETTINGS,
  OFF,
} from './plugin-settings-schema-constants.ts';
import { SETTING_TEXT, type SettingText } from './settings-text-constants.ts';

/** The groups of Logseq's settings page for this plugin, in the order it shows them. */

/** The first choice is the default. */
function enumSetting(key: string, [title, description]: SettingText, choices: string[]): SettingSchemaDesc {
  return {
    key,
    type: 'enum',
    enumChoices: choices,
    enumPicker: 'select',
    default: choices[0] ?? '',
    title,
    description,
  };
}

export function settingHeading(key: string, [title, description]: SettingText): SettingSchemaDesc {
  return { key, type: 'heading', default: null, title, description };
}

function textSetting(key: string, [title, description]: SettingText, fallback = ''): SettingSchemaDesc {
  return { key, type: 'string', default: fallback, title, description };
}

export function appearanceSettings(panel: SettingSchemaDesc[]): SettingSchemaDesc[] {
  return [
    settingHeading('headingAppearance', SETTING_TEXT.appearance),
    ...panel,
    textSetting('appearanceFont', SETTING_TEXT.appearanceFont),
    textSetting('appearanceSize', SETTING_TEXT.appearanceSize, '14'),
    settingHeading('headingLightColours', SETTING_TEXT.lightColours),
    textSetting('appearanceLightBackground', SETTING_TEXT.lightBackground),
    textSetting('appearanceLightText', SETTING_TEXT.lightText),
    settingHeading('headingDarkColours', SETTING_TEXT.darkColours),
    textSetting('appearanceDarkBackground', SETTING_TEXT.darkBackground),
    textSetting('appearanceDarkText', SETTING_TEXT.darkText),
    settingHeading('headingActivity', ['Reply activity and diagnostics', '']),
    enumSetting('activityDetail', SETTING_TEXT.activityDetail, ['summary', 'detailed']),
    {
      key: 'showTurnInspector',
      type: 'boolean',
      default: false,
      title: 'Show Turn Inspector',
      description: 'Review model calls, tool steps and timing for each reply.',
    },
  ];
}

export function modelSettings(models: string[]): SettingSchemaDesc[] {
  return [
    settingHeading('headingModels', SETTING_TEXT.models),
    enumSetting('defaultModel', SETTING_TEXT.defaultModel, models),
    enumSetting(
      'defaultEffort',
      SETTING_TEXT.defaultEffort,
      DEFAULT_EFFORT_CHOICES.map((choice) => choice.label),
    ),
  ];
}

/** The default is a local model, or Off. Never a cloud model. */
export function aiMentionSettings(nativeModels: string[], bridgeModels: string[]): SettingSchemaDesc[] {
  if (!nativeModels.length && !bridgeModels.length) return [];

  const choices = nativeModels.length > 0 ? [...nativeModels, ...bridgeModels, OFF] : [OFF, ...bridgeModels];
  const webSearch: SettingSchemaDesc = { key: AI_WEB_KEY, type: 'boolean', default: false, ...AI_WEB_SEARCH_TEXT };
  return [
    settingHeading('headingWorker', SETTING_TEXT.aiMention),
    enumSetting(AI_MODEL_KEY, SETTING_TEXT.aiModel, choices),
    ...(bridgeModels.length > 0 ? [webSearch] : []),
  ];
}

export function approvalSettings(): SettingSchemaDesc[] {
  return [
    settingHeading('headingChatApprovals', [
      'Automatic approvals for chats',
      'Applies to all Bridge chats unless you override approvals in Chat settings. Enabled actions can run without asking. Browser-local chats always require review.',
    ]),
    ...CHAT_APPROVAL_RULES.map(({ setting, label, hint }): SettingSchemaDesc => ({
      key: setting,
      type: 'boolean',
      default: false,
      title: label,
      description: hint,
    })),
  ];
}

export function memorySettings(): SettingSchemaDesc[] {
  const choices = MEMORY_WORD_SETTINGS.map((choice) => choice.label);
  return [
    settingHeading('headingMemory', SETTING_TEXT.memory),
    { ...enumSetting('memoryWords', SETTING_TEXT.memoryWords, choices), default: DEFAULT_MEMORY_WORDS_LABEL },
    {
      ...enumSetting('memorySaving', SETTING_TEXT.memorySaving, Object.values(MEMORY_SAVING_SETTINGS)),
      default: MEMORY_SAVING_SETTINGS.auto,
    },
  ];
}

export function keyboardSettings(): SettingSchemaDesc[] {
  return [
    settingHeading('headingKeys', SETTING_TEXT.keyboard),
    textSetting('keyNewChat', SETTING_TEXT.newChat, 'Cmd+T'),
    textSetting('keyMicrophone', SETTING_TEXT.microphone, 'Cmd+M'),
    textSetting('keyPrevTab', SETTING_TEXT.previousTab, 'Cmd+Q'),
    textSetting('keyNextTab', SETTING_TEXT.nextTab, 'Cmd+E'),
    textSetting('keyCloseTab', SETTING_TEXT.closeTab, 'Cmd+W'),
  ];
}
