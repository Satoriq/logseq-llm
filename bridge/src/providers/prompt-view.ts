import { NotePassages } from './note-passages.ts';
import { messageText } from '../chats/chat-store/index.ts';
import type { TurnRequest, TurnInfo } from './provider-types.ts';
import { withChatInstructions } from '../../../core/src/prompts/chat-instructions.ts';
import type { PromptView } from '../../../core/src/contracts/prompt-view.ts';
import { formatNotes } from './turn-prompt.ts';

import { systemSections } from '../../../core/src/prompts/system-sections.ts';
const RETRIEVED_SECTION = /\n\n(?=\[\d+\] )/u;
type Inputs = {
  base: string;
  extra?: string;
  today: string;
  attached: string;
  history?: string;
  suffix?: string;
  tools: string;
  local?: boolean;
};

/** Build both the actual prompt and its panel view from the same strings. */
export function compose(request: TurnRequest, info: TurnInfo, parts: Inputs) {
  const sections: PromptView['sections'] = [];

  function add(label: string, text: string) {
    if (text) sections.push({ label, text });

    return text;
  }

  const { extra = '' } = parts;
  const systemBase = parts.base + extra;
  const system = withChatInstructions(systemBase, request.options?.instructions);
  sections.push(...systemSections(parts.base));
  add('Provider instructions', extra);
  add('Chat instructions', system.slice(systemBase.length));
  const latest = request.messages.at(-1);
  const date = add('Time and web', `${parts.today}\n\n`);
  const history = add('Conversation', parts.history ?? '');
  const passages = new NotePassages();
  const memory = sections.find((section) => section.label === 'AI Memory');
  if (memory) passages.compact(memory.text, 'memory');

  const attached = parts.attached
    .split('\n\n')
    .map((part, i) => passages.compact(part, `attachment ${i + 1}`))
    .join('\n\n');
  const retrieved = request.retrievalContext
    ?.split(RETRIEVED_SECTION)
    .map((part, i) => passages.compact(part, `source ${i + 1}`))
    .join('\n\n');
  const notes =
    add('Selected pages and blocks', formatNotes({ attached, retrieved: undefined }, !parts.local)) +
    add('Retrieved notes', formatNotes({ attached: '', retrieved }));
  const preface = date + notes;
  const prompt =
    date +
    history +
    notes +
    add('Message and attachments', latest ? messageText(latest) : '') +
    add('PDF index', parts.suffix ?? '');
  add('Tools', parts.tools);
  const view: PromptView = { model: request.model, resumed: !!info.keepsContext, sections, warnings: [] };
  return { system, prompt, preface, view, passages };
}
