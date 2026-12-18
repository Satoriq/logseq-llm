import { statusLineClassName } from '../../shared/dom/status-line.ts';
import type { StatusTone } from '../../shared/dom/status-line.ts';
import { createElement, updateElement } from '../../shared/dom/element.ts';
import { INSTRUCTIONS_STATUS_TEXT } from './instructions-editor-constants.ts';

/** The line that says what happened to what you typed. */
export class EditorStatus {
  readonly root: HTMLElement;

  constructor(doc: Document) {
    this.root = createElement(doc, 'span', { className: statusLineClassName('neutral') });
  }

  show(text: string, tone: StatusTone = 'neutral'): void {
    updateElement(this.root, { text, className: statusLineClassName(tone) });
  }

  /** Keeps its colour, so an empty line doesn't flicker. */
  clear(): void {
    updateElement(this.root, { text: INSTRUCTIONS_STATUS_TEXT.none });
  }
}

export function isSaveShortcut(event: KeyboardEvent): boolean {
  return (event.metaKey || event.ctrlKey) && event.key === 's';
}
