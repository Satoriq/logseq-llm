import type { PromptView } from '../../../../core/src/contracts/prompt-view.ts';
import { createElement, setChildren } from '../../shared/dom/element.ts';
import { PANEL_ROOT_SELECTOR } from '../../shared/dom/panel-root-constants.ts';
import { ModalDialog } from '../../shared/modal-dialog/index.ts';

import { CHAT_VIEW_CLASS, COMPOSER_TEXT, RUN_TEXT } from './chat-view-constants.ts';
const CHARS_PER_TOKEN = 4;
const estimate = (text: string) => Math.ceil(text.length / CHARS_PER_TOKEN);

export async function showPrompt(root: HTMLElement, load: () => Promise<PromptView>, usage?: string) {
  const host = root.closest<HTMLElement>(PANEL_ROOT_SELECTOR);
  if (!host) return;

  const doc = root.ownerDocument;
  const title = usage ? 'Turn context' : COMPOSER_TEXT.preview;
  const dialog = new ModalDialog({
    document: doc,
    host,
    label: title,
    title,
    closeTitle: 'Close',
    instanceKey: 'prompt-view',
    dialogClassName: CHAT_VIEW_CLASS.promptDialog,
    bodyClassName: CHAT_VIEW_CLASS.promptView,
  });
  const paragraph = (text: string) => createElement(doc, 'p', { text });
  dialog.body.append(paragraph('Preparing context…'));
  dialog.open();

  try {
    const view = await load();
    if (!dialog.root.isConnected) return;

    const { rows, details, total } = sectionBreakdown(doc, view);
    setChildren(dialog.body, [
      createElement(doc, 'div', {
        className: CHAT_VIEW_CLASS.promptSummary,
        children: [
          createElement(doc, 'strong', { text: `≈ ${total.toLocaleString()} tokens` }),
          createElement(doc, 'span', { text: view.model }),
        ],
      }),
      ...rows,
      paragraph(
        'Estimated at four characters per token. Includes the tool list. Excludes media bytes, provider internals and later tool calls.',
      ),
      paragraph(usageDescription(usage)),
      ...(view.resumed ? [paragraph('Resumed session. Earlier context held by the provider is excluded.')] : []),
      ...view.warnings.map(paragraph),
      ...details,
    ]);
  } catch (error) {
    setChildren(dialog.body, [paragraph(error instanceof Error ? error.message : 'Context unavailable.')]);
  }
}

function usageDescription(usage?: string) {
  if (usage === RUN_TEXT.inspect) return 'This provider did not report token usage.';
  if (usage) return `Reported input/output and cache read/write for the turn · ${usage}`;

  return 'Nothing sent to the chat model. Send checks the graph and time again. Text requiring approval is withheld here.';
}

function sectionBreakdown(doc: Document, view: PromptView) {
  const groups = new Map<string, number>();
  let total = 0;
  const details = view.sections.map(({ label, text }) => {
    const count = estimate(text);
    const category = label.startsWith('History ·') ? 'Conversation' : label;
    total += count;
    groups.set(category, (groups.get(category) ?? 0) + count);
    return createElement(doc, 'details', {
      children: [
        createElement(doc, 'summary', { text: `${label} · ${text.length.toLocaleString()} characters` }),
        createElement(doc, 'pre', { text }),
      ],
    });
  });
  const rows = Array.from(groups, ([label, amount]) =>
    createElement(doc, 'div', {
      className: CHAT_VIEW_CLASS.promptAmount,
      children: [
        createElement(doc, 'span', { text: label }),
        createElement(doc, 'span', { text: amount.toLocaleString() }),
        createElement(doc, 'meter', {
          attributes: { 'aria-label': label, min: '0', max: String(Math.max(total, 1)), value: String(amount) },
        }),
      ],
    }),
  );
  return { rows, details, total };
}
