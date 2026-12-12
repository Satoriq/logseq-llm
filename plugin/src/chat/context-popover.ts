import { icon } from '../shared/icon-library/index';
import type { ContextPreferences, SidebarPage } from '../contracts/plugin-contracts';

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

const tokens = (count: number): string => count.toLocaleString('en-US');
const thousands = (count: number): string => `${Math.round(count / 100) / 10}k`;

/**
 * A purpose-built popover rather than a generic action menu: the two sources need independent,
 * persistent switches and the right source is discovered asynchronously from Logseq's DOM.
 */
export function openContextPopover(options: ContextPopoverOptions): () => void {
  const { document, host, anchor } = options;
  const popover = document.createElement('section');
  popover.className = 'lsai-context-pop';
  popover.setAttribute('role', 'dialog');
  popover.setAttribute('aria-label', 'Context sources');
  popover.tabIndex = -1;
  let preferences = { ...options.preferences };
  let rightPages: SidebarPage[] | null = null;
  let closed = false;
  let compressState: { phase: 'idle' | 'working' | 'done' | 'failed'; message?: string } = { phase: 'idle' };

  const close = (): void => {
    if (closed) return;
    closed = true;
    popover.remove();
    anchor.classList.remove('lsai-open');
    anchor.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', onKeydown, true);
    options.onClose?.();
  };

  const outside = (event: Event): void => {
    const target = event.target as Node;
    if (!popover.contains(target) && !anchor.contains(target)) close();
  };
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    close();
    anchor.focus();
  };

  const text = (className: string, value: string): HTMLElement => {
    const element = document.createElement('div');
    element.className = className;
    element.textContent = value;
    return element;
  };
  const toggle = (label: string, detail: string, on: boolean, set: () => void): HTMLButtonElement => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'lsai-context-toggle';
    button.setAttribute('role', 'switch');
    button.setAttribute('aria-checked', String(on));
    const words = document.createElement('span');
    words.className = 'lsai-context-toggle-words';
    const name = document.createElement('span');
    name.className = 'lsai-context-toggle-name';
    name.textContent = label;
    const hint = document.createElement('span');
    hint.className = 'lsai-context-toggle-hint';
    hint.textContent = detail;
    words.append(name, hint);
    const sw = document.createElement('span');
    sw.className = `lsai-switch${on ? ' lsai-on' : ''}`;
    button.append(words, sw);
    button.addEventListener('click', () => set());
    return button;
  };
  const source = (name: string, value: string): HTMLElement => {
    const element = document.createElement('div');
    element.className = 'lsai-context-source';
    element.append(icon(document, 'page', 14), text('lsai-context-source-name', name), text('lsai-context-source-value', value));
    return element;
  };

  const position = (): void => {
    const panelBounds = host.getBoundingClientRect();
    const anchorBounds = anchor.getBoundingClientRect();
    const gap = 6;
    const width = popover.offsetWidth;
    const height = popover.offsetHeight;
    const spaceAbove = anchorBounds.top - panelBounds.top - height - gap;
    popover.style.top = `${spaceAbove >= gap ? spaceAbove : anchorBounds.bottom - panelBounds.top + gap}px`;
    popover.style.left = `${Math.max(gap, Math.min(anchorBounds.left - panelBounds.left, panelBounds.width - width - gap))}px`;
  };

  const render = (): void => {
    popover.replaceChildren();
    const heading = document.createElement('header');
    heading.className = 'lsai-context-head';
    heading.append(text('lsai-context-title', 'Context'), text('lsai-context-copy', 'What pages Claude should know about starting from next message, updates included.'));
    const sections = document.createElement('div');
    sections.className = 'lsai-context-sections';

    const left = document.createElement('section');
    left.className = 'lsai-context-section';
    left.append(text('lsai-context-section-title', 'Left page'));
    const current = options.currentPage;
    left.append(source(current?.kind === 'block' ? 'Zoomed block' : 'Open page', current?.title || 'No page open'));
    left.append(
      toggle('Add open page metadata', 'Name, tags, properties and dates', preferences.leftMetadata, () => {
        preferences = { ...preferences, leftMetadata: !preferences.leftMetadata };
        options.onChange(preferences);
        render();
      }),
      toggle('Full page text', 'Page blocks allowed by your privacy rules', preferences.leftText, () => {
        preferences = { ...preferences, leftText: !preferences.leftText };
        options.onChange(preferences);
        render();
      }),
    );

    const right = document.createElement('section');
    right.className = 'lsai-context-section lsai-context-right';
    right.append(text('lsai-context-section-title', 'Right pages'));
    const rightSummary =
      rightPages === null
        ? 'Checking the right sidebar…'
        : rightPages.length === 0
          ? 'No pages open in the right sidebar'
          : rightPages.map((page) => `${page.title}${page.collapsed ? ' (collapsed)' : ''}`).join(' · ');
    right.append(source('Open pages', rightSummary));
    right.append(
      toggle('Add open page metadata', 'Name, tags, properties and dates', preferences.rightMetadata, () => {
        preferences = { ...preferences, rightMetadata: !preferences.rightMetadata };
        options.onChange(preferences);
        render();
      }),
      toggle('Full pages text', 'Page blocks allowed by your privacy rules', preferences.rightText, () => {
        preferences = { ...preferences, rightText: !preferences.rightText };
        options.onChange(preferences);
        render();
      }),
      toggle('Include collapsed', 'Also add closed right-sidebar pages', preferences.rightCollapsed, () => {
        preferences = { ...preferences, rightCollapsed: !preferences.rightCollapsed };
        options.onChange(preferences);
        render();
      }),
    );
    sections.append(left, right);
    popover.append(heading, sections);
    const conversation = conversationSection();
    if (conversation) popover.append(conversation);
    position();
  };

  /** How full this chat's context is, and Compress when the model can do it. */
  const conversationSection = (): HTMLElement | null => {
    const conversation = options.conversation;
    if (!conversation) return null;
    const section = document.createElement('section');
    section.className = 'lsai-context-section lsai-context-conversation';
    section.append(text('lsai-context-section-title', 'Conversation'));
    const used = conversation.used;
    section.append(
      text(
        'lsai-context-usage',
        used
          ? `The last reply used ${tokens(used.used)} of ${tokens(used.window)} tokens (${Math.round((used.used / used.window) * 100)}%).`
          : 'No reply in this chat has reported its context size yet.',
      ),
    );
    const compress = conversation.compress;
    if (!compress) return section;
    const row = document.createElement('div');
    row.className = 'lsai-context-compress';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'lsai-btn2 lsai-context-compress-button';
    button.textContent = compressState.phase === 'working' ? 'Compressing…' : 'Compress context';
    button.disabled = compressState.phase === 'working';
    button.title = `${conversation.modelLabel} summarizes the earlier part of this chat, so later messages have more room`;
    button.addEventListener('click', () => {
      if (compressState.phase === 'working') return;
      compressState = { phase: 'working' };
      render();
      void compress()
        .then((result) => {
          compressState = {
            phase: 'done',
            message: result.preTokens !== undefined && result.postTokens !== undefined ? `Compressed: about ${thousands(result.preTokens)} → ${thousands(result.postTokens)} tokens.` : 'Compressed.',
          };
        })
        .catch((error: unknown) => {
          compressState = { phase: 'failed', message: error instanceof Error && error.message ? error.message : 'Could not compress.' };
        })
        .finally(() => {
          if (!closed) render();
        });
    });
    const note = compressState.message
      ? text(`lsai-context-toggle-hint${compressState.phase === 'failed' ? ' lsai-bad' : ''}`, compressState.message)
      : text('lsai-context-toggle-hint', `${conversation.modelLabel} summarizes the earlier messages in its own session. Nothing new is sent.`);
    row.append(button, note);
    section.append(row);
    return section;
  };

  host.appendChild(popover);
  anchor.classList.add('lsai-open');
  anchor.setAttribute('aria-expanded', 'true');
  render();
  setTimeout(() => document.addEventListener('pointerdown', outside, true), 0);
  document.addEventListener('keydown', onKeydown, true);
  void options
    .rightSidebarPages()
    .then((pages) => {
      if (closed) return;
      rightPages = pages;
      render();
    })
    .catch(() => {
      if (closed) return;
      rightPages = [];
      render();
    });
  return close;
}
