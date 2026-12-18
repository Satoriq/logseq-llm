export const POPUP_MENU_CLASS = {
  root: 'lsai-pop',
  group: 'lsai-pop-group',
  item: 'lsai-pop-item',
  label: 'lsai-pop-label',
  switch: 'lsai-switch',
  switchOn: 'lsai-on',
  check: 'lsai-pop-check',
  pickerKey: 'lsai-pick-key',
  anchorOpen: 'lsai-open',
} as const;

export const POPUP_MENU_ATTRIBUTE = {
  item: 'data-lsai-menu-item',
} as const;

export const POPUP_MENU_SELECTOR = {
  enabledItem: `[${POPUP_MENU_ATTRIBUTE.item}]:not(:disabled)`,
} as const;

export const POPUP_MENU_ROLE = {
  menu: 'menu',
  item: 'menuitem',
  checkbox: 'menuitemcheckbox',
} as const;

export const POPUP_MENU_KEY = {
  forward: 'ArrowDown',
  backward: 'ArrowUp',
  close: 'Escape',
  leave: 'Tab',
} as const;

export const POPUP_MENU_LAYOUT = { outsideListenerDelayMs: 0 } as const;

export const POPUP_MENU_TEXT = {
  effort: 'Effort',
  check: '✓',
  installLocal: 'Install your first local model in Settings…',
  installLocalTitle: 'Opens plugin settings → Chat models on this Mac',
  browserLocalSource: 'Browser-local · Hugging Face',
  ollamaSource: 'Bridge · Ollama',
  cliSource: (provider: string) => `Bridge CLI · ${provider}`,
  bridgeSource: (provider: string) => `Bridge · ${provider}`,
} as const;
