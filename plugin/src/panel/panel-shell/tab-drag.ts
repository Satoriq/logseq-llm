import { createElement, updateElement } from '../../shared/dom/element.ts';
import { zoneAt } from '../../workspace/tab-layout/index.ts';
import { TAB_STRIP_CLASS } from '../tab-strip/index.ts';
import { DRAG_GHOST_OFFSET_PX, SPLIT_CLASS } from './panel-shell-constants.ts';
import type { Drop } from './types.ts';

/** A press on a tab turns into a drag after this many pixels. */
const DRAG_START_PX = 6;

type Point = { x: number; y: number };

export type TabDragOptions = {
  panelRoot: HTMLElement;
  tabId: string;
  /** The dragged tab's label. */
  title: string;
  /** The tab row is rebuilt: the drag ends with it. */
  signal: AbortSignal;
  /** A press that doesn't move is a click. */
  onClick: () => void;
  onDrop: (drop: Drop) => void;
};

/** Where a tab would land. Over a tab row it joins at that spot; over a chat, the part decides. */
function dropAt(doc: Document, { x, y }: Point, tabId: string): Drop | null {
  const element = doc.elementFromPoint(x, y);
  const group = element?.closest<HTMLElement>(`.${SPLIT_CLASS.group}`);
  const groupId = group?.dataset.group;
  const body = group?.querySelector(`.${SPLIT_CLASS.groupBody}`);
  if (!groupId || !body) return null;

  const tabStrip = element?.closest(`.${TAB_STRIP_CLASS.tabList}`);
  const rect = body.getBoundingClientRect();
  if (!tabStrip) return { groupId, zone: zoneAt(rect, x, y), rect };

  const tabsBefore = [...tabStrip.querySelectorAll<HTMLElement>(`.${TAB_STRIP_CLASS.tab}`)].filter((tab) => {
    const bounds = tab.getBoundingClientRect();
    return tab.dataset.tab !== tabId && x > bounds.left + bounds.width / 2;
  });
  return { groupId, zone: 'center', index: tabsBefore.length, rect };
}

/** The part of the panel a drop would fill, relative to `base`. */
function dropArea({ rect, zone }: Drop, base: DOMRect): Record<'left' | 'top' | 'width' | 'height', string> {
  const isSide = zone === 'left' || zone === 'right';
  const isStacked = zone === 'top' || zone === 'bottom';
  const left = rect.left - base.left + (zone === 'right' ? rect.width / 2 : 0);
  const top = rect.top - base.top + (zone === 'bottom' ? rect.height / 2 : 0);
  return {
    left: `${left}px`,
    top: `${top}px`,
    width: `${isSide ? rect.width / 2 : rect.width}px`,
    height: `${isStacked ? rect.height / 2 : rect.height}px`,
  };
}

/** One press on a tab. Pointer events rather than HTML drag and drop, which Logseq uses for blocks. */
export class TabDrag {
  readonly #options: TabDragOptions;
  readonly #doc: Document;
  readonly #start: Point;
  readonly #mark: HTMLElement;
  readonly #listeners = new AbortController();
  #ghost: HTMLElement | null = null;
  #drop: Drop | null = null;

  constructor(event: PointerEvent, options: TabDragOptions) {
    this.#options = options;
    this.#doc = options.panelRoot.ownerDocument;
    this.#start = { x: event.clientX, y: event.clientY };
    this.#mark = createElement(this.#doc, 'div', { className: TAB_STRIP_CLASS.dragMark });
    this.#listen();
  }

  #listen(): void {
    const doc = this.#doc;
    const { signal } = this.#listeners;

    const end = (): void => this.#end();

    doc.addEventListener('pointermove', (event) => this.#move({ x: event.clientX, y: event.clientY }), { signal });
    doc.addEventListener('pointerup', () => this.#release(), { signal });
    doc.addEventListener('pointercancel', end, { signal });
    doc.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') end();
      },
      { capture: true, signal },
    );
    this.#options.signal.addEventListener('abort', end, { once: true, signal });
  }

  #move(point: Point): void {
    if (!this.#ghost && Math.hypot(point.x - this.#start.x, point.y - this.#start.y) < DRAG_START_PX) return;

    const { panelRoot, tabId } = this.#options;
    this.#ghost ??= this.#begin();
    // Inside the panel, so it stays readable next to the window's edge.
    const base = panelRoot.getBoundingClientRect();
    const { pointer, edge } = DRAG_GHOST_OFFSET_PX;
    const farthest = base.width - this.#ghost.offsetWidth - edge;
    this.#ghost.style.left = `${Math.max(0, Math.min(point.x - base.left + pointer, farthest))}px`;
    this.#ghost.style.top = `${point.y - base.top + pointer}px`;
    this.#drop = dropAt(this.#doc, point, tabId);
    updateElement(this.#mark, { hidden: this.#drop === null });
    if (this.#drop) Object.assign(this.#mark.style, dropArea(this.#drop, base));
  }

  #begin(): HTMLElement {
    const { panelRoot, title } = this.#options;
    const ghost = createElement(this.#doc, 'div', { className: TAB_STRIP_CLASS.dragGhost, text: title });
    panelRoot.append(this.#mark, ghost);
    panelRoot.classList.add(TAB_STRIP_CLASS.dragging);
    return ghost;
  }

  #release(): void {
    const isDragged = this.#ghost !== null;
    this.#end();
    if (!isDragged) this.#options.onClick();
    else if (this.#drop) this.#options.onDrop(this.#drop);
  }

  #end(): void {
    this.#listeners.abort();
    this.#ghost?.remove();
    this.#mark.remove();
    this.#options.panelRoot.classList.remove(TAB_STRIP_CLASS.dragging);
  }
}
