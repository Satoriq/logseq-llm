import { PANEL_ROOT_ID } from '../../shared/dom/panel-root-constants.ts';

const SCROLLING_OVERFLOW: ReadonlySet<string> = new Set(['auto', 'scroll']);

/** The nearest box around `element` that scrolls by itself, inside the panel only. */
export function scrollParent(element: HTMLElement): HTMLElement | null {
  const view = element.ownerDocument.defaultView;

  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const overflowY = view?.getComputedStyle(parent).overflowY ?? '';
    if (SCROLLING_OVERFLOW.has(overflowY) && parent.scrollHeight > parent.clientHeight) return parent;
    if (parent.id === PANEL_ROOT_ID) return null;
  }

  return null;
}

/**
 * Centers `element` in the list that scrolls it. Not scrollIntoView: that scrolls every ancestor too,
 * Logseq's own layout included, which shifts the app up and leaves an empty strip at the bottom.
 */
export function scrollIntoList(element: HTMLElement): void {
  const scroller = scrollParent(element);
  if (!scroller) return;

  const reducedMotion =
    element.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const scrollerBounds = scroller.getBoundingClientRect();
  const bounds = element.getBoundingClientRect();
  const top =
    scroller.scrollTop + (bounds.top - scrollerBounds.top) - Math.max(0, (scrollerBounds.height - bounds.height) / 2);
  scroller.scrollTo({ top: Math.max(0, top), behavior: reducedMotion ? 'auto' : 'smooth' });
}
