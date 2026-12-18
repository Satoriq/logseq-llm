import { createElement, DOM_ATTRIBUTE, setAttributes } from '../../shared/dom/element.ts';
import { createTabLayoutId } from '../../workspace/tab-layout/index.ts';
import { TAB_STRIP_CLASS } from '../tab-strip/index.ts';
import { TAB_HOVER_SIZE_PX, tabHoverElementId } from './panel-shell-constants.ts';

/** The full name of a cropped tab. It is attached to the panel, not the scrollable tab strip. */
export class TabHover {
  readonly #panelRoot: HTMLElement;
  #shown: { tip: HTMLElement; tab: HTMLElement } | null = null;

  constructor(panelRoot: HTMLElement) {
    this.#panelRoot = panelRoot;
  }

  /** Shows a full title only when its label is actually cropped. */
  show(tab: HTMLElement, label: HTMLElement, title: string): void {
    this.hide();
    if (label.scrollWidth <= label.clientWidth + 1) return;

    const tip = createElement(tab.ownerDocument, 'div', {
      className: TAB_STRIP_CLASS.hover,
      text: title,
      attributes: { [DOM_ATTRIBUTE.role]: 'tooltip' },
    });
    tip.id = tabHoverElementId(createTabLayoutId());
    setAttributes(tab, { [DOM_ATTRIBUTE.ariaDescribedBy]: tip.id });
    this.#panelRoot.append(tip);
    this.#place(tip, tab);
    this.#shown = { tip, tab };
  }

  hide(): void {
    if (!this.#shown) return;

    const { tip, tab } = this.#shown;
    setAttributes(tab, { [DOM_ATTRIBUTE.ariaDescribedBy]: null });
    tip.remove();
    this.#shown = null;
  }

  /** Under the tab, or above it when there's no room; always inside the panel. */
  #place(tip: HTMLElement, tab: HTMLElement): void {
    const { gap, margin, minWidth } = TAB_HOVER_SIZE_PX;
    const { style } = tip;
    const base = this.#panelRoot.getBoundingClientRect();
    const rect = tab.getBoundingClientRect();
    style.maxWidth = `${Math.max(minWidth, base.width - margin * 2)}px`;
    const { width, height } = tip.getBoundingClientRect();
    const left = Math.max(margin, Math.min(rect.left - base.left, base.width - width - margin));
    const below = rect.bottom - base.top + gap;
    const above = rect.top - base.top - height - gap;
    const fitsBelow = below + height <= base.height - margin;
    style.left = `${Math.round(left)}px`;
    style.top = `${Math.round(fitsBelow || above < margin ? below : above)}px`;
  }
}
