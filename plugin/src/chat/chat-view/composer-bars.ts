import type { Job } from '../../contracts/plugin-contracts.ts';
import { createButton } from '../../shared/dom/buttons.ts';
import { setChildren, updateElement, createElement } from '../../shared/dom/element.ts';
import { icon } from '../../shared/icon-library/index.ts';
import { BANNER_TEXT, CHAT_VIEW_CLASS, DRAFT_TEXT } from './chat-view-constants.ts';

const USAGE_PAGE = 'https://claude.ai/settings/usage';

type DraftDecision = 'apply' | 'reject';
export type DecideDraft = (decision: DraftDecision) => Promise<void>;

/** An @ai reply that isn't in your notes yet: it can be applied from its chat too. */
export class DraftBar {
  readonly root: HTMLElement;
  readonly #doc: Document;
  /** The draft shown, if it's still waiting. */
  #draftId: string | null = null;

  constructor(doc: Document) {
    this.#doc = doc;
    this.root = createElement(doc, 'div', { className: CHAT_VIEW_CLASS.draft, hidden: true });
  }

  show(job: Job | null, decide: DecideDraft): void {
    if ((job?.id ?? null) === this.#draftId) return;

    this.#draftId = job?.id ?? null;
    updateElement(this.root, { hidden: job === null });
    setChildren(this.root, job ? this.#question(decide) : []);
  }

  #question(decide: DecideDraft): HTMLElement[] {
    const doc = this.#doc;
    const text = createElement(doc, 'span', { className: CHAT_VIEW_CLASS.draftText, text: DRAFT_TEXT.notSaved });

    const setDisabled = (isDisabled: boolean): void => {
      for (const button of buttons) button.disabled = isDisabled;
    };

    const answer = async (decision: DraftDecision): Promise<void> => {
      setDisabled(true);

      try {
        await decide(decision);
      } catch (error) {
        updateElement(text, { text: (error as Error).message });
        setDisabled(false);
      }
    };

    const buttons = [
      createButton(doc, {
        className: CHAT_VIEW_CLASS.rejectDraft,
        label: DRAFT_TEXT.reject,
        title: DRAFT_TEXT.rejectTitle,
        onClick: () => void answer('reject'),
      }),
      createButton(doc, {
        className: CHAT_VIEW_CLASS.applyDraft,
        label: DRAFT_TEXT.apply,
        title: DRAFT_TEXT.applyTitle,
        onClick: () => void answer('apply'),
      }),
    ];
    return [text, ...buttons];
  }
}

/** News about your plan, above the box. */
export class UsageBanner {
  readonly root: HTMLElement;
  readonly #doc: Document;
  readonly #openExternal: (url: string) => void;

  constructor(doc: Document, openExternal: (url: string) => void) {
    this.#doc = doc;
    this.#openExternal = openExternal;
    this.root = createElement(doc, 'div', { className: CHAT_VIEW_CLASS.banner, hidden: true });
  }

  show(text: string | null, close: () => void): void {
    updateElement(this.root, { hidden: text === null });
    setChildren(this.root, text === null ? [] : this.#news(text, close));
  }

  #news(text: string, close: () => void): HTMLElement[] {
    const doc = this.#doc;
    return [
      createElement(doc, 'span', { className: CHAT_VIEW_CLASS.bannerText, text }),
      createButton(doc, {
        className: CHAT_VIEW_CLASS.linkButton,
        label: BANNER_TEXT.viewUsage,
        title: BANNER_TEXT.viewUsageTitle,
        onClick: () => this.#openExternal(USAGE_PAGE),
      }),
      createButton(doc, {
        className: CHAT_VIEW_CLASS.bannerClose,
        title: BANNER_TEXT.close,
        icon: icon(doc, 'close'),
        onClick: close,
      }),
    ];
  }
}
