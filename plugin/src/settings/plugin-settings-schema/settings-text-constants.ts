/** A setting's name and the explanation under it. A heading may have no explanation. */
export type SettingText = readonly [title: string, description: string];

const COLOUR_HEADING_ABOUT = 'Use hex colours or leave blank for the default.';

export const SETTING_TEXT = {
  appearance: ['Panel layout and typography', ''],
  activityDetail: [
    'Activity detail',
    'Summary opens the current safe-action group and folds it when work moves on. Detailed shows every safe tool step. Raw reasoning is never shown.',
  ],
  appearanceFont: [
    'Chat font family',
    'Enter an installed font or CSS font stack, such as "IBM Plex Sans", sans-serif. Leave blank for the default.',
  ],
  appearanceSize: ['Chat font size (px)', '10–32. The default is 14.'],
  lightColours: ['Light mode colours', COLOUR_HEADING_ABOUT],
  lightBackground: ['Background', 'For example #f4f3ef.'],
  lightText: ['Text', 'For example #18181b.'],
  darkColours: ['Dark mode colours', COLOUR_HEADING_ABOUT],
  darkBackground: ['Background', 'For example #111111.'],
  darkText: ['Text', 'For example #f4f4f5.'],
  bridgeService: [
    'Bridge service',
    'A small background program on this computer that connects the panel to Claude, Codex, Ollama and API models. Browser-local models work without it. You can also manage the Bridge in the Engine panel.',
  ],
  models: ['New chat defaults', ''],
  defaultModel: [
    'Default model',
    'New chats start on this model. In a chat, the list under the box changes that chat only.',
  ],
  defaultEffort: [
    'Default effort',
    'Choose the reasoning effort for new chats. Unsupported levels fall back to Auto. You can change effort in each chat.',
  ],
  nativeModels: [
    'Browser-local Hugging Face models',
    'These models run in Logseq and never use the Bridge or a cloud model. Select a model to download and verify it. Enable note search to build a local index.',
  ],
  aiMention: [
    '@ai in your notes',
    'Add @ai to a block or comment for a reply below it. Claude, Codex and Ollama can also change notes after you approve a card in the Inbox. Browser-local models only answer.',
  ],
  aiModel: [
    'Default @ai model',
    'Choose which model answers in your notes. Bridge models skip local-only notes and explain why in the Inbox. Choose Off to disable @ai.',
  ],
  memory: [
    'Chat memory',
    'Edit saved preferences, corrections and project details on the "AI Memory" page. Bridge models can use these memories in chat. Browser-local models do not use them.',
  ],
  memoryWords: [
    'Memory sent with each message',
    'Choose how many words to include from AI Memory. Only whole memories are sent. The model can open other topics by name. Off sends nothing.',
  ],
  memorySaving: [
    'Save memories',
    'Automatic saving lets you undo new memories. After reading notes, files or web pages, the model asks before saving. Choose Always ask to review every save. Deleting a memory always requires approval.',
  ],
  apiKeys: [
    'API keys',
    'Add a provider to the Model menu. API usage is billed separately from subscriptions. The Bridge stores keys in your system password store or, if unavailable, in a private file outside your graph.',
  ],
  privacy: [
    'Privacy rules',
    'Local models can mark a page #private, ai-access:: local-only or ai-access:: none when you ask. Each one shows a card, and only you can undo it. If a note matches more than one list below, the strictest wins.',
  ],
  keyboard: ['Keyboard shortcuts', 'These apply in chat. Use combinations like Cmd+Q, Cmd+Shift+J or Alt+1.'],
  newChat: ['New chat', ''],
  microphone: ['Toggle microphone in current chat', ''],
  previousTab: ['Tab to the left', ''],
  nextTab: ['Tab to the right', ''],
  closeTab: ['Close tab', ''],
} as const satisfies Record<string, SettingText>;
