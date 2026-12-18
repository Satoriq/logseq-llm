import { isUuid } from '../../../../core/src/shared/guards.ts';
import type { EditorPort, ProviderInfo, RagSource } from '../../contracts/plugin-contracts.ts';
import { createButton } from '../../shared/dom/buttons.ts';
import { copyText } from '../../shared/dom/clipboard.ts';
import { createElement, DOM_ATTRIBUTE, setAttributes, setChildren, updateElement } from '../../shared/dom/element.ts';
import { icon } from '../../shared/icon-library/index.ts';
import { renderMarkdown } from '../../shared/markdown-renderer/index.ts';
import { CHAT_ICON_SIZE_PX, CHAT_VIEW_CLASS, MESSAGE_CLASS, MESSAGE_TEXT } from './chat-view-constants.ts';

const CLI_PROVIDER_ID = /^(?:claude|codex)$/iu;
const COPIED_ICON_MS = 1_200;
const DETAIL_SEPARATOR = ' · ';

/** The quiet line under a reply. */
export type ReplyFooter = {
  /** How it was made; empty parts are left out. */
  details: readonly string[];
  /** What Copy copies; no button when there is nothing to copy. */
  text: string;
  isFast?: boolean;
  sources?: readonly RagSource[] | undefined;
};

/** "Opus 5.5 · CLI", or "gemma4:12b · local": how a reply was made. */
export function replyModelLabel(
  providers: readonly ProviderInfo[],
  providerId: string | undefined,
  modelId: string | undefined,
): string {
  const provider = providers.find((candidate) => candidate.id === providerId);
  const model = provider?.models.find((candidate) => candidate.id === modelId);
  const label = model?.label ?? modelId ?? providerId ?? '';
  if (provider?.locality === 'local') return MESSAGE_TEXT.localModel(label);

  // Claude and Codex run through their CLIs on this Mac; the web switch is shown by its own steps.
  return provider && CLI_PROVIDER_ID.test(provider.id) ? MESSAGE_TEXT.cliModel(label) : label;
}

/** One reply: its text, and under it the model, the time, Copy and the notes it used. */
export class AnswerView {
  readonly root: HTMLElement;
  readonly #doc: Document;
  readonly #editor: EditorPort;
  readonly #body: HTMLElement;
  readonly #foot: HTMLElement;

  constructor(doc: Document, editor: EditorPort) {
    this.#doc = doc;
    this.#editor = editor;
    this.#body = createElement(doc, 'div', { className: MESSAGE_CLASS.body });
    this.#foot = createElement(doc, 'div', { className: MESSAGE_CLASS.replyFooter });
    this.root = createElement(doc, 'section', {
      className: MESSAGE_CLASS.answer,
      attributes: { [DOM_ATTRIBUTE.ariaLabel]: MESSAGE_TEXT.agentResponse },
      children: [this.#body, this.#foot],
    });
  }

  /** Plain text while streaming; Markdown at the end. An answer without text is not shown. */
  showPlain(text: string): void {
    updateElement(this.#body, { className: MESSAGE_CLASS.streamingBody, text });
    updateElement(this.root, { hidden: text === '' });
  }

  showMarkdown(text: string): void {
    updateElement(this.#body, { className: MESSAGE_CLASS.body });
    setChildren(this.#body, [renderMarkdown({ doc: this.#doc, editor: this.#editor }, text)]);
  }

  showFooter({ details, text, isFast = false, sources = [] }: ReplyFooter): void {
    setChildren(this.#foot, [
      isFast && icon(this.#doc, 'bolt', CHAT_ICON_SIZE_PX.fast),
      createElement(this.#doc, 'span', {
        className: MESSAGE_CLASS.replyDetails,
        text: details.filter(Boolean).join(DETAIL_SEPARATOR),
      }),
      text !== '' && this.#copyButton(text),
      this.#sourceList(sources),
    ]);
  }

  #copyButton(text: string): HTMLButtonElement {
    const copyIcon = (): SVGSVGElement => icon(this.#doc, 'copy', CHAT_ICON_SIZE_PX.copy);

    const copy = async (): Promise<void> => {
      if (!(await copyText(this.#doc, text))) return;

      setChildren(button, [icon(this.#doc, 'check', CHAT_ICON_SIZE_PX.copy)]);
      setTimeout(() => setChildren(button, [copyIcon()]), COPIED_ICON_MS);
    };

    const button = createButton(this.#doc, {
      className: MESSAGE_CLASS.copyButton,
      title: MESSAGE_TEXT.copy,
      icon: copyIcon(),
      onClick: () => void copy(),
    });
    return button;
  }

  /** Source labels come from the bridge, but validate ids at the UI boundary before navigation. */
  #sourceList(rawSources: readonly RagSource[]): HTMLElement | null {
    const sources = rawSources.filter((source) => isUuid(source.uuid) && typeof source.label === 'string');
    if (sources.length === 0) return null;

    const heading = createButton(this.#doc, {
      className: MESSAGE_CLASS.sourcesTitle,
      title: MESSAGE_TEXT.sourcesTitle,
      content: [
        this.#doc.createTextNode(MESSAGE_TEXT.sourceCount(sources.length)),
        icon(this.#doc, 'chevron', CHAT_ICON_SIZE_PX.chevron),
      ],
      onClick: () => {
        const isCollapsed = list.classList.toggle(CHAT_VIEW_CLASS.collapsed);
        setAttributes(heading, { [DOM_ATTRIBUTE.ariaExpanded]: String(!isCollapsed) });
      },
    });
    setAttributes(heading, { [DOM_ATTRIBUTE.ariaExpanded]: 'false' });
    const list = createElement(this.#doc, 'div', {
      className: MESSAGE_CLASS.sources,
      attributes: { [DOM_ATTRIBUTE.ariaLabel]: MESSAGE_TEXT.sources },
      children: [heading, ...sources.map((source) => this.#sourceButton(source))],
    });
    return list;
  }

  #sourceButton(source: RagSource): HTMLButtonElement {
    return createButton(this.#doc, {
      className: MESSAGE_CLASS.source,
      label: MESSAGE_TEXT.source(source),
      title: MESSAGE_TEXT.openSource(source),
      onClick: () => this.#editor.openBlock(source.uuid.toLowerCase()),
    });
  }
}
