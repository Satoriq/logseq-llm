const LINE_LIMIT = /\b(\d+) lines\b/i;
const CONTEXT_LIMIT = /context|tokens|memory/i;

export function limitReport(message: string): string {
  const lines = LINE_LIMIT.exec(message)?.[1];
  let subject = CONTEXT_LIMIT.test(message) ? 'Context limit reached.' : 'Content limit reached.';
  if (lines) subject = `Result limit reached (${lines} lines).`;

  return `Logseq AI · ${subject} See the chat for details. To report this, share warnings.jsonl from the plugin storage folder.`;
}

/** Logseq replaces the style it was given earlier under the same key. */
export const PANEL_STYLE_KEY = 'lsai-panel';

/** `lsaiToggle` is the click handler main() provides to Logseq. */
export const TOOLBAR_BUTTON = {
  key: 'lsai-toggle',
  template:
    '<a class="button" data-on-click="lsaiToggle" title="Logseq AI"><span style="font-weight:700;font-size:12px;letter-spacing:.5px">AI</span></a>',
} as const;

/** Logseq keeps users' own shortcuts by command key, so a key must not change once released. */
export const PALETTE_COMMAND = {
  togglePanel: { key: 'lsai-toggle', label: 'Logseq AI: Toggle panel', keybinding: { binding: 'mod+alt+a' } },
  checkGpu: { key: 'lsai-gpu-readiness', label: 'Logseq AI: Check GPU readiness' },
  newLocalChat: { key: 'lsai-plugin-engine-chat', label: 'Logseq AI: New Plugin engine local chat (beta)' },
  buildNoteIndex: { key: 'lsai-native-rag-build', label: 'Logseq AI: Download embedding model and build RAG' },
  askSelection: { key: 'lsai-ask-selection', label: 'Logseq AI: Ask about the selected blocks' },
} as const;

export const ASK_TEXT = {
  blockMenu: 'Ask Logseq AI about this block',
  slashCommand: 'Ask Logseq AI',
} as const;

export const LOCAL_CHAT_MESSAGE = {
  notReady: 'Native DB chat is not ready.',
  failed: (reason: string) => `Logseq AI native DB chat: ${reason}`,
} as const;

export const GPU_CHECK_MESSAGE = {
  unknownFailure: 'GPU readiness check failed.',
  failed: (reason: string) => `Logseq AI GPU readiness: ${reason}`,
} as const;
