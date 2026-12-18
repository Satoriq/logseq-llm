import { createElement } from '../../shared/dom/element.ts';
import type { ApprovalView } from '../../contracts/plugin-contracts';
import { APPROVAL_CLASS, APPROVAL_TEXT } from './approval-cards-constants.ts';
import { diffPairs, outlineRows } from './approval-card-view.ts';

/** Text shown exactly as written, never as markup. */
export function preformatted(doc: Document, text: string, variant = ''): HTMLElement {
  return createElement(doc, 'pre', { className: `${APPROVAL_CLASS.pre} ${variant}`, text });
}

function diffList(doc: Document, pairs: readonly { before: string; after: string }[]): HTMLElement {
  return createElement(doc, 'div', {
    className: APPROVAL_CLASS.diffs,
    children: pairs.map((pair) =>
      createElement(doc, 'div', {
        className: APPROVAL_CLASS.diffPair,
        children: [
          preformatted(doc, pair.before, APPROVAL_CLASS.before),
          preformatted(doc, pair.after, APPROVAL_CLASS.after),
        ],
      }),
    ),
  });
}

function outline(doc: Document, text: string, variant: string): HTMLElement {
  return createElement(doc, 'div', {
    className: `${APPROVAL_CLASS.outline} ${variant}`,
    children: outlineRows(text).map((row) => {
      const element = createElement(doc, 'div', { className: APPROVAL_CLASS.outlineRow, text: row.text });
      element.style.paddingLeft = `${row.indentPx}px`;
      return element;
    }),
  });
}

/** What the change does: before/after pairs, the blocks it adds or removes, or its text. */
function changeBody(doc: Document, view: ApprovalView): HTMLElement | null {
  const { body } = view;
  const pairs = diffPairs(body);
  if (pairs) return diffList(doc, pairs);
  if (body.kind === 'blocks') return outline(doc, body.text, '');
  if (body.kind === 'remove') return outline(doc, body.text, APPROVAL_CLASS.outlineRemove);

  return body.kind === 'text' ? preformatted(doc, body.text) : null;
}

function warningList(doc: Document, warnings: readonly string[]): HTMLElement | null {
  if (warnings.length === 0) return null;

  return createElement(doc, 'ul', {
    className: APPROVAL_CLASS.warnings,
    children: warnings.map((warning) => createElement(doc, 'li', { text: APPROVAL_TEXT.warning(warning) })),
  });
}

/** The card's preview; `bannedList` is where a banned-words card puts its blocks and choices. */
export type CardPreview = { children: (HTMLElement | null)[]; bannedList: HTMLElement | null };

export function cardPreview(doc: Document, view: ApprovalView): CardPreview {
  const bannedList =
    view.body.kind === 'banned' ? createElement(doc, 'div', { className: APPROVAL_CLASS.banList }) : null;
  return {
    children: [
      createElement(doc, 'div', { className: APPROVAL_CLASS.target, text: view.target }),
      changeBody(doc, view),
      bannedList,
      warningList(doc, view.warnings),
    ],
    bannedList,
  };
}
