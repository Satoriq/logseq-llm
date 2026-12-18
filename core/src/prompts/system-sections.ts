import type { PromptView } from '../contracts/prompt-view.ts';

// Display boundaries only. Preserve every character, including whitespace between sections.
const SECTION =
  /^The user's own instructions follow\.|^Memory from the user's Logseq page "|^Memory: the user's lasting preferences|^# Instructions for this chat$|^# @ai note question$/gm;

export function systemSections(system: string) {
  const sections: PromptView['sections'] = [];
  let offset = 0;
  let label = 'System rules';

  for (const match of system.matchAll(SECTION)) {
    if (match.index > offset) sections.push({ label, text: system.slice(offset, match.index) });

    const heading = match[0];
    if (heading.startsWith('Memory')) label = 'AI Memory';
    else if (heading.startsWith('# Instructions')) label = 'Chat instructions';
    else if (heading.startsWith('# @ai')) label = 'Worker instructions';
    else label = 'Global prompt';

    offset = match.index;
  }

  if (system.length > offset) sections.push({ label, text: system.slice(offset) });

  return sections;
}
