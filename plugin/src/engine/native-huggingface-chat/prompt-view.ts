import type { PromptView } from '../../../../core/src/contracts/prompt-view.ts';
import { systemSections } from '../../../../core/src/prompts/system-sections.ts';
import type { NativeChatPrompt } from '../gpu/native-huggingface-runtime.ts';
import { CONTEXT_HEADER } from './prompt-trimmer.ts';

const MESSAGE_SECTION = 'Message';
const NOTES_SECTION = 'Retrieved notes';
const TOOL_SECTION = 'Tools';
const QUESTION = '\n\nUser question:\n';

export function nativePromptView(model: string, prompt: NativeChatPrompt): PromptView {
  const sections: PromptView['sections'] = [];

  for (const [index, message] of prompt.messages.entries()) {
    const { role, content } = message;
    if (role === 'system') sections.push(...systemSections(content));
    else if (index === prompt.messages.length - 1) {
      const split = content.startsWith(CONTEXT_HEADER) ? content.indexOf(QUESTION) : -1;
      const start = split < 0 ? 0 : split + QUESTION.length;
      if (start) sections.push({ label: NOTES_SECTION, text: content.slice(0, start) });

      sections.push({ label: MESSAGE_SECTION, text: content.slice(start) });
    } else sections.push({ label: `History · ${role}`, text: content });
  }

  if (prompt.tools?.length) sections.push({ label: TOOL_SECTION, text: JSON.stringify(prompt.tools) });

  return { model, resumed: false, sections, warnings: [] };
}
