import { classNames } from '../shared/dom/class-names.ts';
import { Component } from '../shared/dom/component.ts';
import { anchoredOverlayPosition } from '../shared/dom/anchored-overlay.ts';
import { setChildren, createElement, DOM_ATTRIBUTE, isNode, setAttributes } from '../shared/dom/element.ts';
import { icon } from '../shared/icon-library/index';
import type { ContextPreferences, SidebarPage } from '../contracts/plugin-contracts';
import {
  CONTEXT_POPOVER_CLASS,
  CONTEXT_POPOVER_KEY,
  CONTEXT_POPOVER_LAYOUT,
  CONTEXT_POPOVER_ROLE,
  CONTEXT_POPOVER_TEXT,
} from './context-popover-constants.ts';
import { PERCENT } from '../../../core/src/shared/units.ts';
import { formatThousands } from '../../../core/src/shared/text-format.ts';

export type CurrentContextPage = { uuid: string; title: string; kind: 'page' | 'block' } | null;

export type ContextPopoverOptions = {
  document: Document;
  host: HTMLElement;
  anchor: HTMLButtonElement;
  currentPage: CurrentContextPage;
  preferences: ContextPreferences;
  rightSidebarPages: () => Promise<SidebarPage[]>;
  onChange: (preferences: ContextPreferences) => void;
  onClose?: () => void;
  /** The chat's own context: its latest use, and a way to compress it when the model can. */
  conversation?: ConversationContext;
};

export type CompressResult = { preTokens?: number; postTokens?: number };

export type ConversationContext = {
  modelLabel: string;
  /** The latest reply's context use, or null before one reports it. */
  used: { used: number; window: number } | null;
  /** Only for a model that keeps a session it can compress (Claude). Rejects with the reason. */
  compress?: () => Promise<CompressResult>;
};

type CompressState = { phase: 'idle' | 'working' | 'done' | 'failed'; message?: string };
type ToggleOptions = { label: string; detail: string; on: boolean; onToggle: () => void };

const tokens = (count: number): string => count.toLocaleString('en-US');

function createContextPopoverRoot(document: Document): HTMLElement {
  return createElement(document, 'section', {
    className: CONTEXT_POPOVER_CLASS.root,
    tabIndex: -1,
    attributes: {
      [DOM_ATTRIBUTE.role]: CONTEXT_POPOVER_ROLE.dialog,
      [DOM_ATTRIBUTE.ariaLabel]: CONTEXT_POPOVER_TEXT.dialogLabel,
    },
  });
}

function compressFailureMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : CONTEXT_POPOVER_TEXT.compressFailed;
}

/** A purpose-built source picker with lifecycle-owned listeners and asynchronous right-sidebar discovery. */
class ContextPopover extends Component {
  readonly #options: ContextPopoverOptions;
  readonly #document: Document;
  readonly #host: HTMLElement;
  readonly #anchor: HTMLButtonElement;
  #preferences: ContextPreferences;
  #rightPages: SidebarPage[] | null = null;
  #closed = false;
  #compressState: CompressState = { phase: 'idle' };

  constructor(options: ContextPopoverOptions) {
    super(createContextPopoverRoot(options.document));
    this.#options = options;
    this.#document = options.document;
    this.#host = options.host;
    this.#anchor = options.anchor;
    this.#preferences = { ...options.preferences };
  }

  mount(): void {
    this.#host.appendChild(this.root);
    this.#anchor.classList.add(CONTEXT_POPOVER_CLASS.anchorOpen);
    this.#setAnchorExpanded(true);
    this.#render();
    this.#listenForDismissal();
    this.#loadRightSidebarPages();
  }

  close(): void {
    if (this.#closed) return;

    this.#closed = true;
    this.destroy();
    this.root.remove();
    this.#anchor.classList.remove(CONTEXT_POPOVER_CLASS.anchorOpen);
    this.#setAnchorExpanded(false);
    this.#options.onClose?.();
  }

  #setAnchorExpanded(expanded: boolean): void {
    setAttributes(this.#anchor, { [DOM_ATTRIBUTE.ariaExpanded]: String(expanded) });
  }

  #listenForDismissal(): void {
    this.#document.addEventListener('keydown', (event) => this.#handleKeydown(event), {
      capture: true,
      signal: this.signal,
    });
    setTimeout(() => {
      if (this.signal.aborted) return;

      this.#document.addEventListener('pointerdown', (event) => this.#handleOutsidePointer(event), {
        capture: true,
        signal: this.signal,
      });
    }, CONTEXT_POPOVER_LAYOUT.outsideListenerDelayMs);
  }

  #handleOutsidePointer(event: PointerEvent): void {
    const target = event.target;
    if (!isNode(target)) return;
    if (!this.root.contains(target) && !this.#anchor.contains(target)) this.close();
  }

  #handleKeydown(event: KeyboardEvent): void {
    if (event.key !== CONTEXT_POPOVER_KEY.close) return;

    event.preventDefault();
    event.stopPropagation();
    this.close();
    this.#anchor.focus();
  }

  #text(className: string, value: string): HTMLDivElement {
    return createElement(this.#document, 'div', { className, text: value });
  }

  #createSection(className: string, title: string): HTMLElement {
    return createElement(this.#document, 'section', {
      className,
      children: [this.#text(CONTEXT_POPOVER_CLASS.sectionTitle, title)],
    });
  }

  #createToggle(options: ToggleOptions): HTMLButtonElement {
    const words = createElement(this.#document, 'span', {
      className: CONTEXT_POPOVER_CLASS.toggleWords,
      children: [
        createElement(this.#document, 'span', { className: CONTEXT_POPOVER_CLASS.toggleName, text: options.label }),
        createElement(this.#document, 'span', { className: CONTEXT_POPOVER_CLASS.toggleHint, text: options.detail }),
      ],
    });
    const switchIndicator = createElement(this.#document, 'span', {
      className: classNames(CONTEXT_POPOVER_CLASS.switch, { [CONTEXT_POPOVER_CLASS.switchOn]: options.on }),
    });
    const button = createElement(this.#document, 'button', {
      className: CONTEXT_POPOVER_CLASS.toggle,
      attributes: {
        [DOM_ATTRIBUTE.type]: 'button',
        [DOM_ATTRIBUTE.role]: CONTEXT_POPOVER_ROLE.switch,
        [DOM_ATTRIBUTE.ariaChecked]: String(options.on),
      },
      children: [words, switchIndicator],
    });
    button.addEventListener('click', options.onToggle, { signal: this.signal });
    return button;
  }

  #createSource(name: string, value: string): HTMLElement {
    return createElement(this.#document, 'div', {
      className: CONTEXT_POPOVER_CLASS.source,
      children: [
        icon(this.#document, 'page', CONTEXT_POPOVER_LAYOUT.sourceIconSize),
        this.#text(CONTEXT_POPOVER_CLASS.sourceName, name),
        this.#text(CONTEXT_POPOVER_CLASS.sourceValue, value),
      ],
    });
  }

  #render(): void {
    const conversation = this.#conversationSection();
    setChildren(this.root, [this.#createHeading(), this.#sourceSections(), conversation]);
    this.#position();
  }

  #createHeading(): HTMLElement {
    return createElement(this.#document, 'header', {
      className: CONTEXT_POPOVER_CLASS.heading,
      children: [
        this.#text(CONTEXT_POPOVER_CLASS.title, CONTEXT_POPOVER_TEXT.title),
        this.#text(CONTEXT_POPOVER_CLASS.copy, CONTEXT_POPOVER_TEXT.description),
      ],
    });
  }

  #sourceSections(): HTMLElement {
    return createElement(this.#document, 'div', {
      className: CONTEXT_POPOVER_CLASS.sections,
      children: [this.#leftSection(), this.#rightSection()],
    });
  }

  #leftSection(): HTMLElement {
    const left = this.#createSection(CONTEXT_POPOVER_CLASS.section, CONTEXT_POPOVER_TEXT.leftSection);
    const current = this.#options.currentPage;
    const title = current?.title ?? '';
    left.append(
      this.#createSource(
        current?.kind === 'block' ? CONTEXT_POPOVER_TEXT.zoomedBlock : CONTEXT_POPOVER_TEXT.openPage,
        title === '' ? CONTEXT_POPOVER_TEXT.noPageOpen : title,
      ),
      this.#createPreferenceToggle('leftMetadata', {
        label: CONTEXT_POPOVER_TEXT.addMetadata,
        detail: CONTEXT_POPOVER_TEXT.metadataHint,
      }),
      this.#createPreferenceToggle('leftText', {
        label: CONTEXT_POPOVER_TEXT.fullPageText,
        detail: CONTEXT_POPOVER_TEXT.textHint,
      }),
    );
    return left;
  }

  #rightSection(): HTMLElement {
    const right = this.#createSection(
      classNames(CONTEXT_POPOVER_CLASS.section, { [CONTEXT_POPOVER_CLASS.rightSection]: true }),
      CONTEXT_POPOVER_TEXT.rightSection,
    );
    right.append(
      this.#createSource(CONTEXT_POPOVER_TEXT.openPages, this.#rightPageSummary()),
      this.#createPreferenceToggle('rightMetadata', {
        label: CONTEXT_POPOVER_TEXT.addMetadata,
        detail: CONTEXT_POPOVER_TEXT.metadataHint,
      }),
      this.#createPreferenceToggle('rightText', {
        label: CONTEXT_POPOVER_TEXT.fullPagesText,
        detail: CONTEXT_POPOVER_TEXT.textHint,
      }),
      this.#createPreferenceToggle('rightCollapsed', {
        label: CONTEXT_POPOVER_TEXT.includeCollapsed,
        detail: CONTEXT_POPOVER_TEXT.includeCollapsedHint,
      }),
    );
    return right;
  }

  #createPreferenceToggle(key: keyof ContextPreferences, text: Pick<ToggleOptions, 'label' | 'detail'>): HTMLElement {
    return this.#createToggle({
      ...text,
      on: this.#preferences[key],
      onToggle: () => this.#updatePreferences({ ...this.#preferences, [key]: !this.#preferences[key] }),
    });
  }

  #updatePreferences(preferences: ContextPreferences): void {
    this.#preferences = preferences;
    this.#options.onChange(preferences);
    this.#render();
  }

  #rightPageSummary(): string {
    if (this.#rightPages === null) return CONTEXT_POPOVER_TEXT.checkingRightSidebar;
    if (this.#rightPages.length === 0) return CONTEXT_POPOVER_TEXT.noRightSidebarPages;

    return this.#rightPages
      .map((page) => `${page.title}${page.collapsed ? CONTEXT_POPOVER_TEXT.collapsedSuffix : ''}`)
      .join(CONTEXT_POPOVER_TEXT.sourceSeparator);
  }

  /** How full this chat's context is, and Compress when the model can do it. */
  #conversationSection(): HTMLElement | null {
    const conversation = this.#options.conversation;
    if (!conversation) return null;

    const section = this.#createSection(
      classNames(CONTEXT_POPOVER_CLASS.section, { [CONTEXT_POPOVER_CLASS.conversationSection]: true }),
      CONTEXT_POPOVER_TEXT.conversationSection,
    );
    const used = conversation.used;
    section.append(
      this.#text(
        CONTEXT_POPOVER_CLASS.usage,
        used
          ? CONTEXT_POPOVER_TEXT.contextUsage(
              tokens(used.used),
              tokens(used.window),
              Math.round((used.used / used.window) * PERCENT),
            )
          : CONTEXT_POPOVER_TEXT.noReportedContext,
      ),
    );
    const compress = conversation.compress;
    if (!compress) return section;

    const button = createElement(this.#document, 'button', {
      className: CONTEXT_POPOVER_CLASS.compressionButton,
      text: this.#compressState.phase === 'working' ? CONTEXT_POPOVER_TEXT.compressing : CONTEXT_POPOVER_TEXT.compress,
      title: CONTEXT_POPOVER_TEXT.compressTitle(conversation.modelLabel),
      attributes: { [DOM_ATTRIBUTE.type]: 'button' },
    });
    button.disabled = this.#compressState.phase === 'working';
    button.addEventListener('click', () => this.#startCompression(compress), { signal: this.signal });
    const note = this.#compressState.message
      ? this.#text(
          classNames(CONTEXT_POPOVER_CLASS.toggleHint, {
            [CONTEXT_POPOVER_CLASS.failure]: this.#compressState.phase === 'failed',
          }),
          this.#compressState.message,
        )
      : this.#text(CONTEXT_POPOVER_CLASS.toggleHint, CONTEXT_POPOVER_TEXT.compressNote(conversation.modelLabel));
    section.append(
      createElement(this.#document, 'div', {
        className: CONTEXT_POPOVER_CLASS.compression,
        children: [button, note],
      }),
    );
    return section;
  }

  #startCompression(compress: () => Promise<CompressResult>): void {
    if (this.#compressState.phase === 'working') return;

    this.#compressState = { phase: 'working' };
    this.#render();
    void compress()
      .then((result) => {
        this.#compressState = {
          phase: 'done',
          message:
            result.preTokens !== undefined && result.postTokens !== undefined
              ? CONTEXT_POPOVER_TEXT.compressedAbout(
                  formatThousands(result.preTokens),
                  formatThousands(result.postTokens),
                )
              : CONTEXT_POPOVER_TEXT.compressed,
        };
      })
      .catch((error: unknown) => {
        this.#compressState = { phase: 'failed', message: compressFailureMessage(error) };
      })
      .finally(() => {
        if (!this.#closed) this.#render();
      });
  }

  #position(): void {
    const hostBounds = this.#host.getBoundingClientRect();
    const anchorBounds = this.#anchor.getBoundingClientRect();
    const { top, left } = anchoredOverlayPosition({
      hostBounds,
      anchorBounds,
      overlaySize: { width: this.root.offsetWidth, height: this.root.offsetHeight },
    });
    this.root.style.top = `${top}px`;
    this.root.style.left = `${left}px`;
  }

  #loadRightSidebarPages(): void {
    void this.#options
      .rightSidebarPages()
      .then((pages) => {
        if (this.#closed) return;

        this.#rightPages = pages;
        this.#render();
      })
      .catch(() => {
        // Logseq's sidebar is optional; its unavailable state remains the existing empty-source fallback.
        if (this.#closed) return;

        this.#rightPages = [];
        this.#render();
      });
  }
}

/** Opens a purpose-built source picker rather than a generic action menu. */
export function openContextPopover(options: ContextPopoverOptions): () => void {
  const popover = new ContextPopover(options);
  popover.mount();
  return () => popover.close();
}
