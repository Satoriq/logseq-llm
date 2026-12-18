import { createButton } from '../../shared/dom/buttons.ts';
import { Component } from '../../shared/dom/component.ts';
import { setChildren, createElement, DOM_ATTRIBUTE, setAttributes } from '../../shared/dom/element.ts';
import { contextFraction, contextRing, paintContextRing } from '../../shared/context-ring/index';
import type { ContextUse } from '../../shared/context-ring/index';
import type { ContextItem, ContextPreferences, SidebarPage } from '../../contracts/plugin-contracts';
import { openContextPopover } from '../context-popover';
import type { CompressResult, ConversationContext, CurrentContextPage } from '../context-popover';

export type { CurrentContextPage } from '../context-popover';
import { fullNumber } from '../turn-inspector/trace-labels.ts';
import {
  CONTEXT_CHIPS_CLASS,
  CONTEXT_CHIPS_TEXT,
  CONTEXT_RING_SIZE,
  PANEL_SELECTOR,
  PERCENT,
} from './context-chips-constants.ts';
import { contextItems, isContextOn } from './context-items.ts';

const CLASS = CONTEXT_CHIPS_CLASS;
const TEXT = CONTEXT_CHIPS_TEXT;

/** The chat's model, for the popover's Conversation part. */
export type ConversationModel = {
  modelLabel: string;
  /** Only for a model that keeps a session it can compress. Rejects with the reason. */
  compress?: () => Promise<CompressResult>;
};

export type ContextChipsOptions = {
  doc: Document;
  /** Your Context choices; they're shared by every tab. */
  preferences: () => ContextPreferences;
  savePreferences: (preferences: ContextPreferences) => void;
  rightSidebarPages: () => Promise<SidebarPage[]>;
  /** Absent for an engine whose model keeps no conversation context. */
  conversation?: () => ConversationModel;
};

/**
 * What the next message carries besides its text: the Context button (with the latest reply's
 * context use as a ring) that opens the page choices, and the blocks you pinned. `root` holds
 * the pinned blocks; `slot` holds the Context button.
 */
export class ContextChips extends Component {
  readonly slot: HTMLElement;
  readonly #options: ContextChipsOptions;
  #text = { leftText: false, rightText: false };
  #page: CurrentContextPage = null;
  readonly #pinned = new Map<string, string>();
  /** The latest reply's context use in this chat. */
  #used: ContextUse | null = null;
  #ring: SVGSVGElement | null = null;
  #closePopover: (() => void) | null = null;

  constructor(options: ContextChipsOptions) {
    super(createElement(options.doc, 'div', { className: CLASS.chips }));
    // Only metadata and collapsed-page choices persist across tabs and restarts.
    this.#options = {
      ...options,
      preferences: () => ({ ...options.preferences(), ...this.#text }),
      savePreferences: ({ leftText, rightText, ...shared }) => {
        this.#text = { leftText, rightText };
        options.savePreferences({ ...shared, leftText: false, rightText: false });
      },
    };
    this.slot = createElement(options.doc, 'div', { className: CLASS.slot });
  }

  get page(): CurrentContextPage {
    return this.#page;
  }

  /** The Context popover is open. Your choices are shared, so a change elsewhere waits for it to close. */
  get isOpen(): boolean {
    return this.#closePopover !== null;
  }

  setPage(page: CurrentContextPage): void {
    this.close();
    this.#page = page;
    this.render();
  }

  pin(blocks: readonly { uuid: string; title: string }[]): void {
    for (const block of blocks) this.#pinned.set(block.uuid, block.title);
    this.render();
  }

  /** The newest reply's context use, which the ring shows. */
  setUsed(used: ContextUse): void {
    this.#used = used;
    this.render();
  }

  /** Read at send time, so a page opened or closed after the popover was shown still counts. */
  async items(): Promise<ContextItem[]> {
    const preferences = this.#options.preferences();
    const wantsSidebar = preferences.rightMetadata || preferences.rightText;
    const sidebarPages = wantsSidebar ? await this.#options.rightSidebarPages().catch(() => []) : [];
    return contextItems({
      preferences,
      pageUuid: this.#page?.uuid ?? null,
      sidebarPages,
      pinnedUuids: this.#pinned.keys(),
    }).map((item) => {
      if (item.uuid === this.#page?.uuid.toLowerCase() && (preferences.leftMetadata || preferences.leftText)) {
        return { ...item, source: 'main' };
      }

      const sidebar = sidebarPages.some(
        (page) => page.uuid.toLowerCase() === item.uuid && (preferences.rightCollapsed || !page.collapsed),
      );
      return { ...item, source: sidebar ? 'sidebar' : 'pin' };
    });
  }

  /** Reserve the one-shot selection while the request is in flight. Preview only calls items(). */
  takeText(): () => void {
    const previous = this.#text;
    if (!previous.leftText && !previous.rightText) return () => {};

    const cleared = { leftText: false, rightText: false };
    this.#text = cleared;
    this.close();
    this.render();
    return () => {
      if (this.#text !== cleared) return;

      this.#text = previous;
      this.close();
      this.render();
    };
  }

  close(): void {
    this.#closePopover?.();
  }

  override destroy(): void {
    this.close();
    super.destroy();
  }

  render(): void {
    const { doc } = this.#options;
    const used = this.#used;
    this.#ring = contextRing(doc, used, CONTEXT_RING_SIZE);
    const usedTitle = used
      ? TEXT.used(fullNumber(used.used), fullNumber(used.window), Math.round(contextFraction(used) * PERCENT))
      : '';
    const isOn = isContextOn(this.#options.preferences(), this.#page !== null);
    const button = createButton(doc, {
      className: isOn ? `${CLASS.button} ${CLASS.on}` : CLASS.button,
      title: `${usedTitle}${TEXT.title}`,
      signal: this.signal,
      content: [this.#ring, createElement(doc, 'span', { text: TEXT.button })],
      onClick: () => this.#togglePopover(button),
    });
    setAttributes(button, {
      [DOM_ATTRIBUTE.ariaHasPopup]: 'dialog',
      [DOM_ATTRIBUTE.ariaExpanded]: String(this.isOpen),
    });
    setChildren(this.slot, [button]);
    setChildren(
      this.root,
      [...this.#pinned].map(([uuid, title]) =>
        createButton(doc, {
          className: CLASS.pinned,
          label: TEXT.pinned(title),
          title: TEXT.pinnedTitle,
          signal: this.signal,
          onClick: () => {
            this.#pinned.delete(uuid);
            this.render();
          },
        }),
      ),
    );
  }

  #togglePopover(anchor: HTMLButtonElement): void {
    // A second click closes it. Reopening here would rebuild the button under the new popover,
    // which then measured a detached button and jumped to the panel's top-left corner.
    if (this.#closePopover) return this.close();

    const conversation = this.#conversation();
    // `let`: the popover may close before it returns, and must not see an unassigned `close`.
    let close: (() => void) | null = null;
    close = openContextPopover({
      document: this.#options.doc,
      host: this.slot.closest<HTMLElement>(PANEL_SELECTOR) ?? this.slot,
      anchor,
      currentPage: this.#page,
      preferences: this.#options.preferences(),
      rightSidebarPages: this.#options.rightSidebarPages,
      onChange: this.#options.savePreferences,
      onClose: () => {
        if (this.#closePopover === close) this.#closePopover = null;

        this.render();
      },
      ...(conversation ? { conversation } : {}),
    });
    this.#closePopover = close;
  }

  #conversation(): ConversationContext | undefined {
    const model = this.#options.conversation?.();
    if (!model) return undefined;

    const { compress } = model;
    return {
      modelLabel: model.modelLabel,
      used: this.#used,
      ...(compress
        ? {
            compress: async () => {
              const result = await compress();

              // Shrink the ring now; the popover owns the button, so repaint it in place.
              if (this.#used && result.postTokens !== undefined) {
                this.#used = { used: result.postTokens, window: this.#used.window };
                if (this.#ring) paintContextRing(this.#ring, this.#used);
              }

              return result;
            },
          }
        : {}),
    };
  }
}
