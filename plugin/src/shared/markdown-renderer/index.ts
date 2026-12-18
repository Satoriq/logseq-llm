import { staticDrawing } from './static-drawing.ts';
import { isUuid } from '../../../../core/src/shared/guards.ts';
import { createButton } from '../dom/buttons.ts';
import { updateElement, createElement } from '../dom/element.ts';
import { MARKDOWN_CLASS, MARKDOWN_LIMIT, MARKDOWN_TEXT } from './markdown-renderer-constants.ts';
import { tableAt } from './markdown-table.ts';
import type { ParsedTable } from './markdown-table.ts';
import { renderMermaid } from './mermaid';
import type { RenderContext } from './types';
import { CARRIAGE_RETURN_LINE_BREAK } from '../../../../core/src/shared/text-patterns.ts';

const TAB = /\t/g;
const DIGIT = /\d/;

/**
 * Safe Markdown renderer for model output.
 *
 * Hard rules (the panel runs with Logseq's own page privileges):
 * - Text only ever goes into text nodes. No innerHTML / outerHTML / insertAdjacentHTML.
 * - No <img>, <iframe>, <video>, <audio>, <link>, <script> or <style> is created, ever.
 *   Image Markdown becomes the text "[image: alt]", so a model can't make the app fetch
 *   a URL that carries your notes in it.
 * - Links are chips that show their full URL and open only on click, in the system browser.
 */

/** `**`, `[[` and `((` all take two characters on each side. */
const DOUBLE_MARK_CHARS = 2;

/** A rendered block and `end`, the index of the first line after it. */
type RenderedBlock = { element: HTMLElement; end: number };

const INLINE_TOKEN =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)|(!\[[^\]\n]*\]\([^)\s]*\))|(\[\[[^\]\n]{1,300}\]\])|(\(\([0-9a-f-]{36}\)\))|(\[[^\]\n]+\]\([^)\s]+\))|(https?:\/\/[^\s<>()]+)/gi;
const MARKDOWN_LINK = /^\[([^\]]+)\]\(([^)\s]+)\)$/;
const IMAGE_ALT = /^!\[([^\]]*)\]/;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;
const FENCE = /^\s*```([A-Za-z0-9_-]+)?\s*$/u;
const FENCE_END = /^\s*```/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const QUOTE_LINE = /^>\s?/;

function safeHttpUrl(rawUrl: string): string | null {
  try {
    const parsedUrl = new URL(rawUrl);
    return parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:' ? parsedUrl.href : null;
  } catch {
    return null;
  }
}

function chip(context: RenderContext, options: { label: string; title: string; onClick: () => void }): HTMLElement {
  return createButton(context.doc, { className: MARKDOWN_CLASS.chip, ...options });
}

function text(context: RenderContext, value: string): Text {
  return context.doc.createTextNode(value);
}

/** `[[Page]]` opens the page; `((uuid))` and `[[uuid]]` open the block. */
function referenceChip(context: RenderContext, reference: string): HTMLElement {
  if (isUuid(reference)) {
    const uuid = reference.toLowerCase();
    return chip(context, {
      label: MARKDOWN_TEXT.blockChip,
      title: MARKDOWN_TEXT.openBlock(reference),
      onClick: () => context.editor.openBlock(uuid),
    });
  }

  return chip(context, {
    label: reference,
    title: MARKDOWN_TEXT.openPage(reference),
    onClick: () => context.editor.openPage(reference),
  });
}

/** `[label](url)`: a chip plus the full URL in plain sight. Anything but http(s) stays plain text. */
function markdownLink(context: RenderContext, token: string): Node[] {
  const [, label = token, rawUrl] = MARKDOWN_LINK.exec(token) ?? [];
  const url = rawUrl ? safeHttpUrl(rawUrl) : null;
  if (!url) return [text(context, token)];

  return [
    chip(context, {
      label: MARKDOWN_TEXT.linkChip(label),
      title: url,
      onClick: () => context.editor.openExternal(url),
    }),
    createElement(context.doc, 'span', { className: MARKDOWN_CLASS.url, text: MARKDOWN_TEXT.linkUrl(url) }),
  ];
}

/** A bare URL; sentence punctuation right after it stays text. */
function bareUrl(context: RenderContext, token: string): Node[] {
  const trimmed = token.replace(TRAILING_PUNCTUATION, '');
  const url = safeHttpUrl(trimmed);
  const link = url
    ? chip(context, {
        label: trimmed,
        title: MARKDOWN_TEXT.openUrl(url),
        onClick: () => context.editor.openExternal(url),
      })
    : text(context, trimmed);
  return trimmed.length < token.length ? [link, text(context, token.slice(trimmed.length))] : [link];
}

function nestedInline(context: RenderContext, tag: 'strong' | 'em', content: string): HTMLElement {
  const element = createElement(context.doc, tag);
  renderInline(context, content, element);
  return element;
}

/** The nodes for one inline token; the capture group that matched says which kind it is. */
function inlineToken(context: RenderContext, match: RegExpMatchArray): Node[] {
  const [token, code, strong, emphasis, image, pageReference, blockReference, link] = match;
  if (code) return [createElement(context.doc, 'code', { className: MARKDOWN_CLASS.code, text: token.slice(1, -1) })];
  if (strong) return [nestedInline(context, 'strong', token.slice(DOUBLE_MARK_CHARS, -DOUBLE_MARK_CHARS))];
  if (emphasis) return [nestedInline(context, 'em', token.slice(1, -1))];

  if (image) {
    const alt = IMAGE_ALT.exec(token)?.[1] ?? '';
    return [createElement(context.doc, 'span', { className: MARKDOWN_CLASS.muted, text: MARKDOWN_TEXT.image(alt) })];
  }

  if (pageReference || blockReference) {
    return [referenceChip(context, token.slice(DOUBLE_MARK_CHARS, -DOUBLE_MARK_CHARS))];
  }

  if (link) return markdownLink(context, token);

  return bareUrl(context, token);
}

/** Inline Markdown: `code`, **bold**, *italic*, [[refs]], [text](url), ![img](url), bare URLs. */
export function renderInline(context: RenderContext, source: string, destination: Node): void {
  let lastTokenEnd = 0;

  for (const match of source.matchAll(INLINE_TOKEN)) {
    const tokenStart = match.index;
    if (tokenStart > lastTokenEnd) destination.appendChild(text(context, source.slice(lastTokenEnd, tokenStart)));

    for (const node of inlineToken(context, match)) destination.appendChild(node);
    lastTokenEnd = tokenStart + match[0].length;
  }

  if (lastTokenEnd < source.length) destination.appendChild(text(context, source.slice(lastTokenEnd)));
}

function inlineElement<K extends keyof HTMLElementTagNameMap>(
  context: RenderContext,
  tag: K,
  source: string,
): HTMLElementTagNameMap[K] {
  const element = createElement(context.doc, tag);
  renderInline(context, source, element);
  return element;
}

type TableCellContent = { source: string; alignment: string | null };

function tableCell(context: RenderContext, tag: 'th' | 'td', { source, alignment }: TableCellContent): HTMLElement {
  const cell = inlineElement(context, tag, source);
  if (tag === 'th') cell.scope = 'col';
  if (alignment) cell.style.textAlign = alignment;

  return cell;
}

function renderTable(context: RenderContext, table: ParsedTable): HTMLElement {
  const { doc } = context;
  const tableRow = (tag: 'th' | 'td', cells: readonly string[]): HTMLElement =>
    createElement(doc, 'tr', {
      children: cells.map((source, index) =>
        tableCell(context, tag, { source, alignment: table.alignments[index] ?? null }),
      ),
    });
  const headRow = tableRow('th', table.headings);
  const bodyRows = table.rows.map((row) => tableRow('td', row));
  return createElement(doc, 'div', {
    className: MARKDOWN_CLASS.tableWrap,
    children: [
      createElement(doc, 'table', {
        className: MARKDOWN_CLASS.table,
        children: [
          createElement(doc, 'thead', { children: [headRow] }),
          createElement(doc, 'tbody', { children: bodyRows }),
        ],
      }),
    ],
  });
}

function codeBlock(context: RenderContext, source: string): HTMLElement {
  return createElement(context.doc, 'pre', {
    className: MARKDOWN_CLASS.pre,
    children: [createElement(context.doc, 'code', { text: source })],
  });
}

function mermaidFallback(context: RenderContext, source: string): HTMLElement {
  return createElement(context.doc, 'div', {
    className: MARKDOWN_CLASS.mermaidFallback,
    children: [
      createElement(context.doc, 'div', {
        className: MARKDOWN_CLASS.mermaidFallbackTitle,
        text: MARKDOWN_TEXT.mermaidUnsupported,
      }),
      codeBlock(context, source),
    ],
  });
}

/** A fenced block; an unclosed fence runs to the end. Mermaid becomes a diagram when its type is supported. */
function fencedBlock(context: RenderContext, lines: readonly string[], start: number): RenderedBlock | null {
  const fence = FENCE.exec(lines[start] ?? '');
  if (!fence) return null;

  let closing = start + 1;
  while (closing < lines.length && !FENCE_END.test(lines[closing] ?? '')) closing += 1;
  const source = lines.slice(start + 1, closing).join('\n');
  const end = Math.min(closing + 1, lines.length);
  const language = (fence[1] ?? '').toLowerCase();
  if (language === 'svg' && closing < lines.length) {
    const drawing = staticDrawing(context.doc, source);
    if (drawing) return { element: drawing, end };
  }
  if (language !== 'mermaid') return { element: codeBlock(context, source), end };

  return { element: renderMermaid(context, source) ?? mermaidFallback(context, source), end };
}

function headingBlock(context: RenderContext, lines: readonly string[], start: number): RenderedBlock | null {
  const heading = HEADING.exec(lines[start] ?? '');
  if (!heading) return null;

  const level = Math.min(
    MARKDOWN_LIMIT.maxHeadingLevel,
    (heading[1] ?? '#').length + MARKDOWN_LIMIT.headingLevelOffset,
  );
  const element = inlineElement(context, `h${level}` as 'h3', heading[2] ?? '');
  updateElement(element, { className: MARKDOWN_CLASS.heading });
  return { element, end: start + 1 };
}

function listItem(context: RenderContext, item: RegExpExecArray): HTMLElement {
  const [, leadingSpace = '', , itemText = ''] = item;
  const element = inlineElement(context, 'li', itemText);
  const indent = leadingSpace.replace(TAB, ' '.repeat(MARKDOWN_LIMIT.spacesPerListLevel)).length;
  const depth = Math.min(Math.floor(indent / MARKDOWN_LIMIT.spacesPerListLevel), MARKDOWN_LIMIT.maxListDepth);
  if (depth > 0) element.style.marginLeft = `${depth * MARKDOWN_LIMIT.listIndentEm}em`;

  return element;
}

/** Consecutive list lines form one list, numbered when the first item is. Indentation shows nesting. */
function listBlock(context: RenderContext, lines: readonly string[], start: number): RenderedBlock | null {
  const first = LIST_ITEM.exec(lines[start] ?? '');
  if (!first) return null;

  const items: HTMLElement[] = [];
  let end = start;

  for (let item: RegExpExecArray | null = first; item; item = LIST_ITEM.exec(lines[end] ?? '')) {
    items.push(listItem(context, item));
    end += 1;
  }

  const tag = DIGIT.test(first[2] ?? '') ? 'ol' : 'ul';
  return { element: createElement(context.doc, tag, { className: MARKDOWN_CLASS.list, children: items }), end };
}

function quoteBlock(context: RenderContext, lines: readonly string[], start: number): RenderedBlock | null {
  let end = start;
  const quoteLines: HTMLElement[] = [];

  while (end < lines.length && QUOTE_LINE.test(lines[end] ?? '')) {
    quoteLines.push(inlineElement(context, 'div', (lines[end] ?? '').replace(QUOTE_LINE, '')));
    end += 1;
  }

  if (quoteLines.length === 0) return null;

  return {
    element: createElement(context.doc, 'blockquote', { className: MARKDOWN_CLASS.quote, children: quoteLines }),
    end,
  };
}

function tableBlock(context: RenderContext, lines: readonly string[], start: number): RenderedBlock | null {
  const table = tableAt(lines, start);
  return table ? { element: renderTable(context, table), end: table.end } : null;
}

/** Tried in order at each line; plain text that matches none becomes part of a paragraph. */
const BLOCK_READERS = [fencedBlock, tableBlock, headingBlock, listBlock, quoteBlock] as const;

function paragraph(context: RenderContext, paragraphLines: readonly string[]): HTMLElement {
  const element = createElement(context.doc, 'p');
  paragraphLines.forEach((line, index) => {
    if (index > 0) element.appendChild(createElement(context.doc, 'br'));

    renderInline(context, line, element);
  });
  return element;
}

/** Block Markdown: paragraphs, headings, lists, quotes, fenced code, tables and safe Mermaid previews. */
export function renderMarkdown(context: RenderContext, markdown: string): DocumentFragment {
  const fragment = context.doc.createDocumentFragment();
  const lines = markdown.replace(CARRIAGE_RETURN_LINE_BREAK, '\n').split('\n');
  let paragraphLines: string[] = [];

  const flushParagraph = (): void => {
    if (paragraphLines.length > 0) fragment.appendChild(paragraph(context, paragraphLines));

    paragraphLines = [];
  };

  let lineIndex = 0;

  while (lineIndex < lines.length) {
    const start = lineIndex;
    const block = BLOCK_READERS.reduce<RenderedBlock | null>(
      (found, read) => found ?? read(context, lines, start),
      null,
    );
    const line = lines[lineIndex] ?? '';

    if (block) {
      flushParagraph();
      fragment.appendChild(block.element);
      lineIndex = block.end;
    } else {
      if (line.trim() === '') flushParagraph();
      else paragraphLines.push(line);

      lineIndex += 1;
    }
  }

  flushParagraph();
  return fragment;
}
