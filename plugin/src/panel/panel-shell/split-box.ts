import { createElement } from '../../shared/dom/element.ts';
import { clampRatio } from '../../workspace/tab-layout/index.ts';
import type { Split } from '../../workspace/tab-layout/index.ts';
import { PANEL_TEXT, SPLIT_CLASS, splitClassName } from './panel-shell-constants.ts';

const EVEN_SPLIT_RATIO = 0.5;

export type SplitBoxOptions = {
  doc: Document;
  signal: AbortSignal;
  split: Split;
  first: HTMLElement;
  second: HTMLElement;
  /** You dragged the line between them. They are already that size. */
  onResized: (ratio: number) => void;
  /** You double-clicked it for half and half. */
  onEvened: (ratio: number) => void;
};

function share({ first, second }: SplitBoxOptions, ratio: number): void {
  first.style.setProperty('flex', `${ratio} 1 0`);
  second.style.setProperty('flex', `${1 - ratio} 1 0`);
}

/** Follows the pointer on the elements themselves, so the chats aren't rebuilt while you drag. */
function followSash(event: PointerEvent, sash: HTMLElement, options: SplitBoxOptions): void {
  if (event.button !== 0) return;

  event.preventDefault();
  sash.setPointerCapture(event.pointerId);
  const listeners = new AbortController();
  const { signal } = listeners;
  options.signal.addEventListener('abort', () => listeners.abort(), { once: true, signal });
  let ratio: number | null = null;

  const move = ({ clientX, clientY }: PointerEvent): void => {
    const bounds = sash.parentElement?.getBoundingClientRect();
    if (!bounds) return;

    const across = (clientX - bounds.left) / bounds.width;
    const down = (clientY - bounds.top) / bounds.height;
    ratio = clampRatio(options.split.dir === 'row' ? across : down);
    share(options, ratio);
  };

  const finish = (): void => {
    listeners.abort();
    if (ratio !== null) options.onResized(ratio);
  };

  sash.addEventListener('pointermove', move, { signal });
  sash.addEventListener('pointerup', finish, { signal });
  sash.addEventListener('pointercancel', finish, { signal });
}

/** Two parts of the panel with a line between them that you can drag. */
export function createSplitBox(options: SplitBoxOptions): HTMLElement {
  const { doc, split, first, second, onEvened } = options;
  const sash = createElement(doc, 'div', { className: SPLIT_CLASS.sash, title: PANEL_TEXT.resizeSplit });
  const binding = { signal: options.signal };
  sash.addEventListener('pointerdown', (event) => followSash(event, sash, options), binding);
  sash.addEventListener('dblclick', () => onEvened(EVEN_SPLIT_RATIO), binding);
  share(options, split.ratio);
  return createElement(doc, 'div', { className: splitClassName(split.dir), children: [first, sash, second] });
}
