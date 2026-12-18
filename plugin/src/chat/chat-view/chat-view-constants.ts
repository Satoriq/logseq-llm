import type { RagSource } from '../../contracts/plugin-contracts';

export const CHAT_VIEW_CLASS = {
  promptDialog: 'lsai-prompt-dialog',
  promptSummary: 'lsai-prompt-summary',
  promptView: 'lsai-prompt-view',
  promptAmount: 'lsai-prompt-amount',
  popup: 'lsai-limit-popup',
  limitActions: 'lsai-limit-actions',
  dismissLimit: 'lsai-limit-dismiss',
  view: 'lsai-view',
  workspace: 'lsai-workspace',
  log: 'lsai-log',
  jump: 'lsai-jump',
  notice: 'lsai-notice',
  error: 'lsai-error',
  footer: 'lsai-foot',
  draft: 'lsai-draft',
  draftText: 'lsai-draft-text',
  rejectDraft: 'lsai-reject',
  applyDraft: 'lsai-apply',
  banner: 'lsai-banner',
  bannerText: 'lsai-banner-text',
  bannerClose: 'lsai-icon lsai-banner-close',
  linkButton: 'lsai-linkbtn',
  collapsed: 'lsai-collapsed',
  detailedActivity: 'lsai-activity-detailed',
} as const;

export const COMPOSER_CLASS = {
  root: 'lsai-composer',
  input: 'lsai-input',
  actions: 'lsai-actions',
  moreButton: 'lsai-round lsai-plus',
  gap: 'lsai-gap',
  send: 'lsai-send',
  stop: 'lsai-stop',
  cancelling: 'lsai-cancelling',
  choices: 'lsai-under',
  settingsButton: 'lsai-icon lsai-open-settings',
} as const;

export const EMPTY_CHAT_CLASS = {
  root: 'lsai-empty',
  title: 'lsai-empty-title',
  copy: 'lsai-empty-copy',
  suggestions: 'lsai-empty-actions',
  suggestion: 'lsai-empty-action',
} as const;

export const MESSAGE_CLASS = {
  userTurn: 'lsai-turn lsai-user-turn',
  turnHead: 'lsai-turn-head',
  turnRole: 'lsai-turn-role',
  time: 'lsai-time',
  userMessage: 'lsai-msg lsai-user',
  userText: 'lsai-user-text',
  long: 'lsai-long',
  open: 'lsai-open',
  /** Plays the entry animation once. */
  fresh: 'lsai-new',
  answer: 'lsai-msg lsai-assistant lsai-answer',
  body: 'lsai-body',
  streamingBody: 'lsai-body lsai-plain',
  /** Text that is not rendered as Markdown yet. */
  plain: 'lsai-plain',
  replyFooter: 'lsai-reply-foot',
  replyDetails: 'lsai-reply-meta',
  copyButton: 'lsai-copy',
  sources: 'lsai-rag-sources lsai-collapsed',
  sourcesTitle: 'lsai-rag-sources-title',
  source: 'lsai-rag-source',
} as const;

export const RUN_CLASS = {
  root: 'lsai-msg lsai-assistant lsai-run lsai-streaming lsai-new',
  streaming: 'lsai-streaming',
  open: 'lsai-run-open',
  hasTrace: 'lsai-has-trace',
  header: 'lsai-run-header',
  head: 'lsai-run-head',
  marker: 'lsai-run-marker',
  state: 'lsai-run-state',
  summary: 'lsai-run-summary',
  count: 'lsai-run-count',
  trace: 'lsai-run-trace',
  slot: 'lsai-slot',
  status: 'lsai-live',
} as const;

export const RUN_CONTEXT_CLASS = {
  button: 'lsai-run-context',
  label: 'lsai-run-context-label',
  popover: 'lsai-run-context-pop',
  title: 'lsai-run-context-pop-title',
  value: 'lsai-run-context-pop-value',
  detail: 'lsai-run-context-pop-detail',
  meter: 'lsai-run-context-pop-meter',
  fill: 'lsai-run-context-pop-fill',
} as const;

export const STEPS_CLASS = {
  root: 'lsai-steps',
  body: 'lsai-steps-body',
  head: 'lsai-steps-head',
  tokens: 'lsai-step-tokens',
  expanded: 'lsai-steps-expanded',
  detailed: 'lsai-detailed',
  runningStep: 'lsai-step lsai-running',
  running: 'lsai-running',
  succeeded: 'lsai-ok',
  failed: 'lsai-fail',
  /** A step whose change card already shows it. */
  shownAsChange: 'lsai-as-change',
  icon: 'lsai-step-icon',
  verb: 'lsai-step-verb',
  text: 'lsai-step-text',
} as const;

export const THINKING_CLASS = {
  root: 'lsai-thinking',
  head: 'lsai-thinking-head',
  body: 'lsai-thinking-body',
  row: 'lsai-thinking-row',
  dot: 'lsai-thinking-dot',
  label: 'lsai-thinking-text',
  said: 'lsai-thinking-said',
} as const;

export const TIMEOUT_WARNING_CLASS = {
  root: 'lsai-timeout-warning',
  text: 'lsai-timeout-warning-text',
  continueButton: 'lsai-timeout-continue',
} as const;

export const RUN_PHASE_CLASS = {
  working: 'lsai-run-working',
  review: 'lsai-run-review',
  completed: 'lsai-run-completed',
  failed: 'lsai-run-failed',
  stopped: 'lsai-run-stopped',
} as const;

export const RUN_PHASE_LABEL = {
  working: 'Working',
  review: 'Review required',
  completed: 'Completed',
  failed: 'Failed',
  stopped: 'Stopped',
} as const;

export const CHAT_VIEW_TEXT = {
  conversation: 'Conversation',
  jump: 'Jump to latest',
  jumpTitle: 'Scroll to the newest activity',
  nothingToSave: 'Nothing new to save.',
  stopFailed: 'Could not stop the reply. Try Stop again.',
  saveFailed: (message: string) => `Could not save: ${message}`,
  sendFailed: (message: string) => `Could not send: ${message}`,
  queuedTaskFailed: (message: string | undefined) => `Could not start a queued task: ${message ?? 'unknown error'}`,
  handOffWhileBusy: 'Wait for this answer to finish, then pick the other model.',
  handOffFailed: (message: string) => `Could not continue this chat there: ${message}`,
  handOffNoAnswer: 'the other engine did not answer.',
  bridgeRestarted: 'The bridge restarted, so this reply was lost. Send your message again.',
  unknownError: 'error',
  newChat: 'New chat',
  fastWithCredits:
    "Fast mode is on for this chat. It's paid from your usage credits at higher rates, even with plan usage left, and the next message pays that rate for the whole chat so far.",
  fastWithoutCredits: 'Fast mode is on, but you have no usage credits, so replies stay at normal speed.',
  unknownProvider: 'This provider',
  imagesUnsupported: (provider: string) =>
    `${provider} cannot receive image attachments. Choose Codex, Ollama, or a vision-capable API model.`,
} as const;

export const DRAFT_TEXT = {
  notSaved: "This reply isn't in your notes yet.",
  reject: 'Reject',
  rejectTitle: 'Throw this draft away',
  apply: 'Apply',
  applyTitle: 'Save this as a reply to your note',
} as const;

export const BANNER_TEXT = {
  viewUsage: 'View usage',
  viewUsageTitle: 'Open your usage on claude.ai',
  close: 'Hide this until it changes',
} as const;

export const COMPOSER_TEXT = {
  placeholder: {
    browserLocal: { idle: 'Message local Plugin engine…', busy: 'Local model is responding…' },
    bridge: { idle: 'Message Logseq AI…', busy: 'Add a task to the queue…' },
  },
  inputTitle: {
    browserLocal: 'Drop or paste an image and type a message. Requires a vision-capable model.',
    bridge: 'Drop PDFs, .txt/.md files or images here. Paste a copied image with Ctrl+V or ⌘V.',
  },
  more: 'Chat actions',
  preview: 'Preview context',
  send: 'Send (Enter). Shift+Enter makes a new line.',
  stop: 'Stop the reply',
  cancelling: 'Cancelling…',
  cancellingLabel: 'Cancelling reply',
  settings: 'Settings',
  pluginSettings: 'Plugin settings',
  pluginSettingsTitle: 'Models, changes, @ai, privacy and the keyboard',
  rules: 'System prompt',
  rulesTitle: "Replaces Claude's and Codex's own, which are written for coding",
  saveChat: 'Save chat to a page',
  saveChatTitle: 'Puts this chat in your notes, one block per message. A card asks first.',
} as const;

export const EMPTY_CHAT_TEXT = {
  title: 'What are you working on?',
  pageTitle: (title: string) => `Work with ${title}`,
  copy: 'Ask about your notes, turn an idea into tasks, or find connections across pages.',
  pageCopy:
    'Your open-page context is ready for the next message. Start with a question or choose a useful first step.',
} as const;

/** Suggestions only fill the box; nothing is sent until you press Send. */
export const EMPTY_CHAT_SUGGESTIONS = [
  { label: 'Summarize this page', prompt: 'Summarize the current page and list the key points.' },
  {
    label: 'Find related notes',
    prompt: 'Find notes related to the current page and explain the strongest connections.',
  },
  { label: 'Turn this into tasks', prompt: 'Suggest actionable tasks based on the current page.' },
] as const;

const sourceName = (source: RagSource): string => source.label || 'Logseq block';

export const MESSAGE_TEXT = {
  you: 'You',
  yourRequest: 'Your request',
  agentResponse: 'Agent response',
  copy: 'Copy this reply',
  localModel: (label: string) => `${label} · local`,
  cliModel: (label: string) => `${label} · CLI`,
  sources: 'Retrieved Logseq sources',
  sourcesTitle: 'Show or hide retrieved Logseq sources',
  sourceCount: (count: number) => `Sources · ${count}`,
  source: sourceName,
  openSource: (source: RagSource) => `Open source: ${sourceName(source)}`,
} as const;

const actionCount = (count: number): string => `${count} ${count === 1 ? 'action' : 'actions'}`;

export const RUN_TEXT = {
  /** The answer before its first token. */
  emptyAnswer: '',
  activity: 'Agent activity',
  headTitle: 'Show or hide this task’s activity',
  inspect: 'Inspect turn context',
  usageTitle: 'Input / output, cache read / write',
  stepsTitle: 'Show or hide the steps',
  thinking: 'Thinking',
  thinkingLocally: 'Thinking locally',
  thinkingActivity: 'Thinking activity',
  reasoning: (pass: number, isLocal: boolean) => {
    if (pass === 1) return isLocal ? 'Reasoning locally' : 'Reasoning';

    return `${isLocal ? 'Local reasoning' : 'Reasoning'} pass ${pass}`;
  },
  starting: 'Starting',
  startingTask: 'Starting task',
  localModelPreparing: 'Local model is preparing a response',
  stillWorking: 'Still working',
  working: RUN_PHASE_LABEL.working,
  interrupted: 'interrupted',
  reviewChange: 'Review a proposed change',
  responseReady: 'Response ready',
  taskComplete: 'Task complete',
  taskFailed: 'Task ended with an error',
  taskStopped: 'Task stopped',
  writingResponse: 'Writing response',
  usingSources: (count: number) => `Using ${count} note source${count === 1 ? '' : 's'}`,
  withoutNotes: 'Continuing without note retrieval',
  searchingNotes: 'Searching your notes',
  actionCount,
  activityDuration: (elapsed: string) => `Activity · ${elapsed}`,
  failedCount: (count: number) => `${count} failed`,
  hiddenByPrivacy: (count: number) => ` · ${count} hidden by your privacy settings`,
} as const;

export const RUN_CONTEXT_TEXT = {
  buttonTitle: 'Show context use for this turn',
  label: (tokens: string) => `Context ${tokens}`,
  summary: (used: string, window: string, percent: number) =>
    `Context: ${used} of ${window} tokens (${percent}%). Show details.`,
  heading: 'Context',
  value: (used: string, window: string) => `${used} / ${window} tokens`,
  detail: (percent: number) => `${percent}% of this model’s context window`,
  meter: 'Context window used',
  popover: 'Context use',
} as const;

export const TIMEOUT_WARNING_TEXT = {
  warning: (elapsed: string, remaining: string) =>
    `This API reply has been running for ${elapsed}. To prevent accidental loops, it will automatically stop in ${remaining}. You can change the API reply timeout in Settings.`,
  continue: 'Continue without a time limit',
  continueTitle: 'Let this API reply continue until it finishes or you press Stop',
  continuing: 'Continuing…',
  alreadyEnded: 'Reply already ended',
  retry: 'Try again',
  continued: 'This API reply will continue without a time limit. You can still press Stop at any time.',
} as const;

export const CHAT_ICON_SIZE_PX = { fast: 12, copy: 13, step: 13, contextRing: 13, chevron: 14 } as const;

export const COMPOSER_SIZE = { fallbackLineHeightPx: 22, maxLines: 6, verticalPaddingPx: 4 } as const;

/** Within this distance of the end, new text keeps the view scrolled down. */
export const SCROLL_END_TOLERANCE_PX = { thinking: 24, log: 96 } as const;

export const LIMIT_POPUP = {
  title: 'Logseq AI',
  dismiss: 'Dismiss',
  mute: 'Mute repeats this session',
  muteHint: 'Hide future copies of this warning in popups and chats until the plugin reloads.',
  panel: '#lsai-panel',
};
