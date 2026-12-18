import type { MenuRow } from '../../shared/popup-menu/index.ts';
import { CHAT_OPTIONS_TEXT } from '../chat-options-dialog-constants.ts';
import { COMPOSER_TEXT } from './chat-view-constants.ts';

/** The + menu. */
export function chatMenuRows(isDisabled: boolean, saveChat: () => void): MenuRow[] {
  return [
    {
      kind: 'item',
      label: COMPOSER_TEXT.saveChat,
      name: 'save',
      title: COMPOSER_TEXT.saveChatTitle,
      disabled: isDisabled,
      pick: saveChat,
    },
  ];
}

export function settingsMenuRows(actions: {
  openPluginSettings: () => void;
  openRules: () => void;
  openInstructions: () => void;
  isBrowserLocal: boolean;
}): MenuRow[] {
  const instructions: MenuRow = {
    kind: 'item',
    label: CHAT_OPTIONS_TEXT.instructions,
    value: 'instructions',
    name: 'page',
    pick: actions.openInstructions,
  };
  if (actions.isBrowserLocal) return [instructions];

  return [
    instructions,
    {
      kind: 'item',
      label: COMPOSER_TEXT.pluginSettings,
      value: 'plugin',
      name: 'settings',
      title: COMPOSER_TEXT.pluginSettingsTitle,
      pick: actions.openPluginSettings,
    },
    {
      kind: 'item',
      label: COMPOSER_TEXT.rules,
      value: 'rules',
      name: 'pencil',
      title: COMPOSER_TEXT.rulesTitle,
      pick: actions.openRules,
    },
  ];
}
