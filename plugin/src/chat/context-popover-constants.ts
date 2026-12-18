export const CONTEXT_POPOVER_CLASS = {
  root: 'lsai-context-pop',
  anchorOpen: 'lsai-open',
  heading: 'lsai-context-head',
  title: 'lsai-context-title',
  copy: 'lsai-context-copy',
  sections: 'lsai-context-sections',
  section: 'lsai-context-section',
  rightSection: 'lsai-context-right',
  conversationSection: 'lsai-context-conversation',
  sectionTitle: 'lsai-context-section-title',
  source: 'lsai-context-source',
  sourceName: 'lsai-context-source-name',
  sourceValue: 'lsai-context-source-value',
  toggle: 'lsai-context-toggle',
  toggleWords: 'lsai-context-toggle-words',
  toggleName: 'lsai-context-toggle-name',
  toggleHint: 'lsai-context-toggle-hint',
  failure: 'lsai-bad',
  switch: 'lsai-switch',
  switchOn: 'lsai-on',
  compression: 'lsai-context-compress',
  compressionButton: 'lsai-btn2 lsai-context-compress-button',
  usage: 'lsai-context-usage',
} as const;

export const CONTEXT_POPOVER_ROLE = {
  dialog: 'dialog',
  switch: 'switch',
} as const;

export const CONTEXT_POPOVER_KEY = { close: 'Escape' } as const;

export const CONTEXT_POPOVER_LAYOUT = {
  outsideListenerDelayMs: 0,
  sourceIconSize: 14,
} as const;

export const CONTEXT_POPOVER_TEXT = {
  dialogLabel: 'Context sources',
  title: 'Context',
  description:
    'Claude and Codex can use open page metadata to decide which pages to read. They may skip a page. To include its text with your next message only, turn on Full page text on the left or Full pages text on the right.',
  leftSection: 'Left page',
  rightSection: 'Right pages',
  conversationSection: 'Conversation',
  zoomedBlock: 'Zoomed block',
  openPage: 'Open page',
  noPageOpen: 'No page open',
  openPages: 'Open pages',
  checkingRightSidebar: 'Checking the right sidebar…',
  noRightSidebarPages: 'No pages open in the right sidebar',
  collapsedSuffix: ' (collapsed)',
  sourceSeparator: ' · ',
  addMetadata: 'Add open page metadata',
  metadataHint: 'Name, tags, properties and dates',
  fullPageText: 'Full page text',
  fullPagesText: 'Full pages text',
  textHint: 'Page blocks allowed by your privacy rules',
  includeCollapsed: 'Include collapsed',
  includeCollapsedHint: 'Also add closed right-sidebar pages',
  noReportedContext: 'No reply in this chat has reported its context size yet.',
  compressing: 'Compressing…',
  compress: 'Compress context',
  compressTitle: (modelLabel: string): string =>
    `${modelLabel} summarizes the earlier part of this chat, so later messages have more room`,
  compressNote: (modelLabel: string): string =>
    `${modelLabel} summarizes the earlier messages in its own session. Nothing new is sent.`,
  compressed: 'Compressed.',
  compressedAbout: (before: string, after: string): string => `Compressed: about ${before} → ${after} tokens.`,
  compressFailed: 'Could not compress.',
  contextUsage: (used: string, window: string, percentage: number): string =>
    `The last reply used ${used} of ${window} tokens (${percentage}%).`,
} as const;
