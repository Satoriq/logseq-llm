import { classNames } from '../../shared/dom/class-names.ts';
import { Component } from '../../shared/dom/component.ts';
import { createElement, DOM_ATTRIBUTE } from '../../shared/dom/element.ts';
import {
  PANEL_MOUNT_CLASS,
  PANEL_MOUNT_ID,
  PANEL_MOUNT_ROLE,
  PANEL_MOUNT_SELECTOR,
  PANEL_MOUNT_STYLE,
  PANEL_MOUNT_TEXT,
  panelResizeSize,
  panelSideClass,
} from './panel-mount-constants.ts';
import type { Mount, PanelMountOptions } from './types';

export type { Mount } from './types';
export { PANEL_MOUNT_ID as PANEL_ID, PANEL_MOUNT_SELECTOR as SELECTORS } from './panel-mount-constants.ts';

type PanelElements = { root: HTMLDivElement; handle: HTMLDivElement };

function createPanelElements(document: Document): PanelElements {
  const handle = createElement(document, 'div', {
    className: PANEL_MOUNT_CLASS.resizeHandle,
    title: PANEL_MOUNT_TEXT.resizeHandle,
  });
  const root = createElement(document, 'div', {
    id: PANEL_MOUNT_ID,
    attributes: {
      [DOM_ATTRIBUTE.role]: PANEL_MOUNT_ROLE.landmark,
      [DOM_ATTRIBUTE.ariaLabel]: PANEL_MOUNT_TEXT.landmark,
    },
    children: [handle],
  });
  return { root, handle };
}

function isSidePanel(side: PanelMountOptions['side']): boolean {
  return side === 'left' || side === 'right';
}

/**
 * Puts the panel into Logseq's own DOM (like logseq-panes-mode does) and keeps it there.
 * All host selectors live in the mount constants, so a Logseq update needs one place fixed.
 */
class PanelMount extends Component implements Mount {
  readonly #document: Document;
  readonly #options: PanelMountOptions;
  readonly #html: HTMLElement;
  readonly #window: Window;
  readonly #handle: HTMLDivElement;
  readonly #observer: MutationObserver;
  #side: PanelMountOptions['side'];
  #size: number;
  #visible = true;
  #scheduled = false;

  constructor(document: Document, options: PanelMountOptions) {
    const elements = createPanelElements(document);
    super(elements.root);
    this.#document = document;
    this.#options = options;
    this.#html = document.documentElement;
    this.#window = document.defaultView ?? globalThis.window;
    this.#handle = elements.handle;
    this.#side = options.side;
    this.#size = options.size;
    this.#observer = new MutationObserver(() => this.#schedulePlacement());
    this.#handle.addEventListener('pointerdown', (event) => this.#startResize(event), { signal: this.signal });
  }

  mount(): void {
    this.#observer.observe(this.#document.body, { childList: true, subtree: true });
    this.#applyLayout();
  }

  setSide(side: PanelMountOptions['side'], size: number): void {
    this.#side = side;
    this.#size = size;
    this.#applyLayout();
  }

  setVisible(visible: boolean): void {
    this.#visible = visible;
    this.#applyLayout();
  }

  override destroy(): void {
    this.#observer.disconnect();
    super.destroy();
    this.root.remove();
    this.#html.classList.remove(PANEL_MOUNT_CLASS.openRight);
    this.#html.style.removeProperty(PANEL_MOUNT_STYLE.pageOffset);
  }

  #placeRoot(): void {
    const container = this.#document.querySelector(PANEL_MOUNT_SELECTOR.container);

    if (isSidePanel(this.#side)) {
      if (container && this.root.parentElement !== container) container.appendChild(this.root);
      if (!container && this.root.parentElement !== this.#document.body) this.#document.body.appendChild(this.root);
    } else if (this.root.parentElement !== this.#document.body) {
      this.#document.body.appendChild(this.root);
    }
  }

  #applyLayout(): void {
    this.root.className = classNames(panelSideClass(this.#side), { [PANEL_MOUNT_CLASS.hidden]: !this.#visible });
    this.#applySize();
    // Lets our CSS move Logseq's bottom-right help button out from under the panel.
    this.#html.classList.toggle(PANEL_MOUNT_CLASS.openRight, this.#visible && this.#side === 'right');
    this.#placeRoot();
  }

  #applySize(): void {
    const size = `${this.#size}px`;
    this.root.style.setProperty(PANEL_MOUNT_STYLE.size, size);
    this.#html.style.setProperty(PANEL_MOUNT_STYLE.pageOffset, size);
  }

  #schedulePlacement(): void {
    if (this.#scheduled) return;

    this.#scheduled = true;
    this.#window.requestAnimationFrame(() => {
      this.#scheduled = false;

      if (!this.root.isConnected || (isSidePanel(this.#side) && this.root.parentElement !== this.#findContainer())) {
        this.#placeRoot();
      }
    });
  }

  #findContainer(): Element | null {
    return this.#document.querySelector(PANEL_MOUNT_SELECTOR.container);
  }

  #startResize(event: PointerEvent): void {
    event.preventDefault();
    this.#handle.setPointerCapture(event.pointerId);
    const start = { x: event.clientX, y: event.clientY, size: this.#size };

    const move = (pointerEvent: PointerEvent): void => {
      this.#size = panelResizeSize({
        side: this.#side,
        initialSize: start.size,
        initialX: start.x,
        initialY: start.y,
        currentX: pointerEvent.clientX,
        currentY: pointerEvent.clientY,
        viewportWidth: this.#window.innerWidth,
        viewportHeight: this.#window.innerHeight,
      });
      this.#applySize();
    };

    const up = (): void => {
      this.#handle.removeEventListener('pointermove', move);
      this.#handle.removeEventListener('pointerup', up);
      this.#options.onResize(this.#size);
    };

    this.#handle.addEventListener('pointermove', move, { signal: this.signal });
    this.#handle.addEventListener('pointerup', up, { signal: this.signal });
  }
}

/**
 * Layout (from Logseq 2.0.2's DOM):
 *   main#app-container-wrapper > div#app-container (flex row)
 *     ├─ div#left-container   (the page)
 *     ├─ div#right-sidebar    (Logseq's own sidebar)
 *     └─ div#lsai-panel       ← ours, appended last; `order:-1` moves it to the left
 * Top/bottom: the panel floats over the page at full width (fixed position).
 */
export function mountPanel(document: Document, options: PanelMountOptions): Mount {
  document.getElementById(PANEL_MOUNT_ID)?.remove(); // stale copy from a previous plugin load
  const mount = new PanelMount(document, options);
  mount.mount();
  return mount;
}
