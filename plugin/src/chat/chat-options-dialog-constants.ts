export const CHAT_OPTIONS_CLASS = {
  field: 'lsai-field',
  fieldText: 'lsai-field-text',
  fieldPicker: 'lsai-field-pick',
  fieldStack: 'lsai-field lsai-field-stack',
  settingTitle: 'lsai-setting-title',
  hint: 'lsai-hint',
  switchButton: 'lsai-switch-btn',
  switch: 'lsai-switch',
  switchOn: 'lsai-on',
  linkButton: 'lsai-linkbtn',
  instructions: 'lsai-input lsai-chat-instructions',
  secondaryAction: 'lsai-btn2',
  primaryAction: 'lsai-primary',
} as const;

export const CHAT_OPTIONS_ROLE = { switch: 'switch' } as const;

export const CHAT_OPTIONS_COMPACT = [
  { value: '', label: 'Auto' },
  { value: '200k', label: '200k tokens' },
  { value: '500k', label: '500k tokens' },
  { value: '1M', label: '1M tokens' },
] as const;

export const CHAT_OPTIONS_LIMIT = {
  instructionsCharacters: 4_000,
  instructionsRows: 3,
} as const;

export const CHAT_OPTIONS_TEXT = {
  dialogLabel: 'Chat settings',
  title: 'Chat settings',
  close: 'Close',
  inheritedRules: 'Plugin defaults are shown below. Changing a switch applies only to this chat.',
  chatRules: 'These rules apply only to this chat.',
  useDefaults: 'Use plugin defaults',
  useDefaultsHint: 'Remove this chat’s change-approval override',
  backupModel: 'Backup model',
  backupModelHint: 'Answers when the model you picked is overloaded.',
  noBackupModel: 'None',
  compactAt: 'Compact the chat at',
  compactAtHint: 'How long it gets before Claude summarizes the older part.',
  instructions: 'Instructions for this chat',
  instructionsPlaceholder: 'For example: answer in Ukrainian.',
  toolsNotice: 'Tools and permissions stay fixed: Claude can only reach your notes through the bridge.',
  makeDefault: 'Make default',
  makeDefaultHint: "Use Claude's options here and in every new chat",
  apply: 'Apply to this chat',
  applyHint: 'Use these in this chat only',
} as const;
