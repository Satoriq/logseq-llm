import type { RenderContext } from './types';
import { renderMermaid } from './mermaid';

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

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createElement<K extends keyof HTMLElementTagNameMap>(context: RenderContext, tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const element = context.doc.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function chip(context: RenderContext, label: string, title: string, onClick: () => void): HTMLElement {
  const button = createElement(context, 'button', 'lsai-chip', label);
  button.type = 'button';
  button.title = title;
  button.addEventListener('click', (event) => {
    event.preventDefault();
    onClick();
  });
  return button;
}

function safeHttpUrl(rawUrl: string): string | null {
  try {
    const parsedUrl = new URL(rawUrl);
    return parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:' ? parsedUrl.href : null;
  } catch {
    return null;
  }
}

type TableAlignment = 'left' | 'center' | 'right' | null;

/** Splits a GFM table row while leaving escaped pipes and inline-code pipes alone. */
function tableCells(line: string): string[] | null {
  let source = line.trim();
  if (!source.includes('|')) return null;
  if (source.startsWith('|')) source = source.slice(1);
  if (/(^|[^\\])\|$/u.test(source)) source = source.slice(0, -1);
  const cells: string[] = [];
  let cell = '';
  let inCode = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index] as string;
    const next = source[index + 1];
    if (character === '\\' && next === '|') {
      cell += '|';
      index += 1;
    } else if (character === '`') {
      inCode = !inCode;
      cell += character;
    } else if (character === '|' && !inCode) {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += character;
    }
  }
  cells.push(cell.trim());
  return cells;
}

function tableAlignment(cell: string): TableAlignment {
  const match = /^(:)?-{3,}(:)?$/u.exec(cell.trim());
  if (!match) return null;
  return match[1] && match[2] ? 'center' : match[2] ? 'right' : match[1] ? 'left' : null;
}

type ParsedTable = { headings: string[]; alignments: TableAlignment[]; rows: string[][]; next: number };

/** A small GFM table reader. It intentionally needs the separator line, avoiding prose with a pipe. */
function tableAt(lines: readonly string[], start: number): ParsedTable | null {
  const headings = tableCells(lines[start] ?? '');
  const divider = tableCells(lines[start + 1] ?? '');
  if (!headings || !divider || headings.length === 0 || headings.length !== divider.length) return null;
  const alignments = divider.map(tableAlignment);
  if (!divider.every((cell) => /^:?-{3,}:?$/u.test(cell.trim()))) return null;
  const rows: string[][] = [];
  let next = start + 2;
  while (next < lines.length) {
    const row = tableCells(lines[next] ?? '');
    if (!row) break;
    const normalized = row.slice(0, headings.length);
    while (normalized.length < headings.length) normalized.push('');
    rows.push(normalized);
    next += 1;
  }
  return { headings, alignments, rows, next };
}

function renderTable(context: RenderContext, tableData: ParsedTable): HTMLElement {
  const wrap = createElement(context, 'div', 'lsai-table-wrap');
  const table = createElement(context, 'table', 'lsai-table');
  const head = createElement(context, 'thead');
  const headRow = createElement(context, 'tr');
  tableData.headings.forEach((heading, index) => {
    const cell = createElement(context, 'th');
    cell.scope = 'col';
    const alignment = tableData.alignments[index];
    if (alignment) cell.style.textAlign = alignment;
    renderInline(context, heading, cell);
    headRow.appendChild(cell);
  });
  head.appendChild(headRow);
  const body = createElement(context, 'tbody');
  tableData.rows.forEach((row) => {
    const rowElement = createElement(context, 'tr');
    row.forEach((value, index) => {
      const cell = createElement(context, 'td');
      const alignment = tableData.alignments[index];
      if (alignment) cell.style.textAlign = alignment;
      renderInline(context, value, cell);
      rowElement.appendChild(cell);
    });
    body.appendChild(rowElement);
  });
  table.append(head, body);
  wrap.appendChild(table);
  return wrap;
}

function mermaidFallback(context: RenderContext, source: string): HTMLElement {
  const wrap = createElement(context, 'div', 'lsai-mermaid-fallback');
  wrap.appendChild(createElement(context, 'div', 'lsai-mermaid-fallback-title', 'Mermaid source (this diagram type is not supported yet)'));
  const preformatted = createElement(context, 'pre', 'lsai-pre');
  preformatted.appendChild(createElement(context, 'code', undefined, source));
  wrap.appendChild(preformatted);
  return wrap;
}

/** Inline Markdown: `code`, **bold**, *italic*, [[refs]], [text](url), ![img](url), bare URLs. */
export function renderInline(context: RenderContext, text: string, destination: Node): void {
  const inlineTokenPattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)|(!\[[^\]\n]*\]\([^)\s]*\))|(\[\[[^\]\n]{1,300}\]\])|(\(\([0-9a-f-]{36}\)\))|(\[[^\]\n]+\]\([^)\s]+\))|(https?:\/\/[^\s<>()]+)/gi;
  let lastTokenEnd = 0;
  for (const match of text.matchAll(inlineTokenPattern)) {
    const tokenStart = match.index ?? 0;
    if (tokenStart > lastTokenEnd) destination.appendChild(context.doc.createTextNode(text.slice(lastTokenEnd, tokenStart)));
    const token = match[0];
    if (match[1]) {
      destination.appendChild(createElement(context, 'code', 'lsai-code', token.slice(1, -1)));
    } else if (match[2]) {
      const strong = createElement(context, 'strong');
      renderInline(context, token.slice(2, -2), strong);
      destination.appendChild(strong);
    } else if (match[3]) {
      const emphasis = createElement(context, 'em');
      renderInline(context, token.slice(1, -1), emphasis);
      destination.appendChild(emphasis);
    } else if (match[4]) {
      const altText = /^!\[([^\]]*)\]/.exec(token)?.[1] ?? '';
      destination.appendChild(createElement(context, 'span', 'lsai-muted', `[image: ${altText || 'no description'}]`));
    } else if (match[5] || match[6]) {
      const reference = token.slice(2, -2);
      if (UUID_RE.test(reference)) {
        destination.appendChild(chip(context, '↗ block', `Open block ${reference}`, () => context.editor.openBlock(reference.toLowerCase())));
      } else {
        destination.appendChild(chip(context, reference, `Open page "${reference}"`, () => context.editor.openPage(reference)));
      }
    } else if (match[7]) {
      const markdownLink = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      const url = markdownLink?.[2] ? safeHttpUrl(markdownLink[2]) : null;
      const label = markdownLink?.[1] ?? token;
      if (url) {
        destination.appendChild(chip(context, `${label} ↗`, url, () => context.editor.openExternal(url)));
        destination.appendChild(createElement(context, 'span', 'lsai-url', ` (${url})`));
      } else {
        destination.appendChild(context.doc.createTextNode(token));
      }
    } else if (match[8]) {
      const trimmed = token.replace(/[.,;:!?]+$/, '');
      const url = safeHttpUrl(trimmed);
      if (url) destination.appendChild(chip(context, trimmed, `Open ${url} in your browser`, () => context.editor.openExternal(url)));
      else destination.appendChild(context.doc.createTextNode(trimmed));
      if (trimmed.length < token.length) destination.appendChild(context.doc.createTextNode(token.slice(trimmed.length)));
    }
    lastTokenEnd = tokenStart + token.length;
  }
  if (lastTokenEnd < text.length) destination.appendChild(context.doc.createTextNode(text.slice(lastTokenEnd)));
}

/** Block Markdown: paragraphs, headings, lists, quotes, fenced code, tables and safe Mermaid previews. */
export function renderMarkdown(context: RenderContext, markdown: string): DocumentFragment {
  const fragment = context.doc.createDocumentFragment();
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let lineIndex = 0;
  let paragraphLines: string[] = [];
  const flushParagraph = (): void => {
    if (paragraphLines.length === 0) return;
    const paragraph = createElement(context, 'p');
    paragraphLines.forEach((paragraphLine, index) => {
      if (index > 0) paragraph.appendChild(createElement(context, 'br'));
      renderInline(context, paragraphLine, paragraph);
    });
    fragment.appendChild(paragraph);
    paragraphLines = [];
  };
  while (lineIndex < lines.length) {
    const line = lines[lineIndex] ?? '';
    const fence = /^\s*```([A-Za-z0-9_-]+)?\s*$/u.exec(line);
    if (fence) {
      flushParagraph();
      const codeLines: string[] = [];
      lineIndex += 1;
      while (lineIndex < lines.length && !/^\s*```/.test(lines[lineIndex] ?? '')) codeLines.push(lines[lineIndex++] ?? '');
      if (lineIndex < lines.length) lineIndex += 1;
      const source = codeLines.join('\n');
      const language = (fence[1] ?? '').toLocaleLowerCase();
      if (language === 'mermaid') fragment.appendChild(renderMermaid(context, source) ?? mermaidFallback(context, source));
      else {
        const preformatted = createElement(context, 'pre', 'lsai-pre');
        preformatted.appendChild(createElement(context, 'code', undefined, source));
        fragment.appendChild(preformatted);
      }
      continue;
    }
    const tableData = tableAt(lines, lineIndex);
    if (tableData) {
      flushParagraph();
      fragment.appendChild(renderTable(context, tableData));
      lineIndex = tableData.next;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      const level = Math.min(6, (heading[1] ?? '#').length + 2) as 3 | 4 | 5 | 6;
      const headingElement = createElement(context, `h${level}` as 'h3', 'lsai-h');
      renderInline(context, heading[2] ?? '', headingElement);
      fragment.appendChild(headingElement);
      lineIndex += 1;
      continue;
    }
    const listItem = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (listItem) {
      flushParagraph();
      const ordered = /\d/.test(listItem[2] ?? '');
      const list = createElement(context, ordered ? 'ol' : 'ul', 'lsai-list');
      while (lineIndex < lines.length) {
        const matchedItem = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[lineIndex] ?? '');
        if (!matchedItem) break;
        const item = createElement(context, 'li');
        const depth = Math.floor((matchedItem[1] ?? '').replace(/\t/g, '  ').length / 2);
        if (depth > 0) item.style.marginLeft = `${Math.min(depth, 6) * 1.1}em`;
        renderInline(context, matchedItem[3] ?? '', item);
        list.appendChild(item);
        lineIndex += 1;
      }
      fragment.appendChild(list);
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      flushParagraph();
      const blockquote = createElement(context, 'blockquote', 'lsai-quote');
      while (lineIndex < lines.length && /^>\s?/.test(lines[lineIndex] ?? '')) {
        const quoteLine = createElement(context, 'div');
        renderInline(context, (lines[lineIndex] ?? '').replace(/^>\s?/, ''), quoteLine);
        blockquote.appendChild(quoteLine);
        lineIndex += 1;
      }
      fragment.appendChild(blockquote);
      continue;
    }
    if (line.trim() === '') {
      flushParagraph();
      lineIndex += 1;
      continue;
    }
    paragraphLines.push(line);
    lineIndex += 1;
  }
  flushParagraph();
  return fragment;
}
