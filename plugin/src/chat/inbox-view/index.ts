import { ChangeCards } from '../approval-cards/index';
import { icon } from '../../shared/icon-library/index';
import { renderMarkdown } from '../../shared/markdown-renderer/index';
import type { Job } from '../../contracts/plugin-contracts';
import type { BridgeClient } from '../../transport/bridge-client/index';
import type { InboxDeps } from './types';

export type { InboxDeps } from './types';

/**
 * Requests you wrote in your notes with @ai. They come here wherever you are in the panel: what's
 * running, and drafts waiting for Apply, which only then go into the graph as a reply.
 * Built with createElement/textContent only (see shared/markdown-renderer.ts for the rules).
 */

const STATE_TEXT: Partial<Record<Job['state'], string>> = {
  queued: 'Waiting…',
  working: 'Working…',
  applying: 'Saving…',
  backlog: 'Found while nothing was listening',
  failed: "Didn't finish",
};

export class Inbox {
  readonly root: HTMLElement;
  #dependencies: InboxDeps;
  #list: HTMLElement;
  #count: HTMLElement;
  #jobs: Job[] = [];
  /** The change a request is waiting on: the same card as in a chat. */
  #changes: ChangeCards;

  constructor(dependencies: InboxDeps) {
    this.#dependencies = dependencies;
    this.#changes = new ChangeCards({ doc: dependencies.doc, bridge: dependencies.bridge, onChange: () => undefined });
    this.root = this.#h('div', `lsai-inbox${dependencies.closed() ? ' lsai-collapsed' : ''}`);
    this.root.hidden = true;
    const header = this.#button('lsai-inbox-head', '', 'Show or hide the Inbox', () => this.#dependencies.setClosed(this.root.classList.toggle('lsai-collapsed')));
    this.#count = this.#h('span', 'lsai-hint');
    header.append(this.#h('strong', undefined, 'Inbox'), this.#count, icon(dependencies.doc, 'chevron', 14));
    this.#list = this.#h('div', 'lsai-inbox-list');
    this.root.append(header, this.#list);
  }

  /** The draft waiting on this chat, if any. */
  draftFor(chatId: string | null): Job | null {
    return this.#jobs.find((job) => job.state === 'draft' && job.chatId === chatId) ?? null;
  }

  async decide(job: Job, decision: 'apply' | 'reject' | 'run'): Promise<void> {
    const bridge = this.#inboxBridge();
    if (!bridge) return;
    const jobs = await bridge.decideInbox(job.id, decision);
    if (jobs) this.#show(jobs);
  }

  #h<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    const element = this.#dependencies.doc.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  #button(className: string, text: string, title: string, onClick: () => void): HTMLButtonElement {
    const button = this.#h('button', className, text);
    button.type = 'button';
    button.title = title;
    button.addEventListener('click', (event) => {
      event.preventDefault();
      onClick();
    });
    return button;
  }

  async refresh(): Promise<void> {
    const bridge = this.#inboxBridge();
    // Native DB chats intentionally have no Bridge inbox. Hide the legacy
    // area instead of invoking a method that their client does not implement.
    if (!bridge) {
      this.#show([]);
      return;
    }
    const jobs = await bridge.inbox().catch(() => null);
    this.#show(jobs ?? []);
  }

  #inboxBridge(): BridgeClient | null {
    const bridge = this.#dependencies.bridge() as Partial<BridgeClient> | null;
    return bridge && typeof bridge.inbox === 'function' && typeof bridge.decideInbox === 'function' ? bridge as BridgeClient : null;
  }

  #show(jobs: Job[]): void {
    this.#jobs = jobs;
    this.root.hidden = jobs.length === 0;
    this.#count.textContent = String(jobs.length);
    this.#changes.clear();
    this.#list.replaceChildren(...jobs.map((job) => this.#row(job)));
    this.#dependencies.onChange();
  }

  async #decide(job: Job, decision: 'apply' | 'reject' | 'run', row: HTMLElement, status: HTMLElement): Promise<void> {
    for (const button of row.querySelectorAll('button')) button.disabled = true;
    try {
      await this.decide(job, decision);
    } catch (error) {
      status.textContent = (error as Error).message;
      for (const button of row.querySelectorAll('button')) button.disabled = false;
    }
  }

  #row(job: Job): HTMLElement {
    const row = this.#h('div', `lsai-job lsai-job-${job.state}`);
    row.dataset.job = job.id;
    const request = job.text.replace(/\s+/g, ' ').trim();
    const head = this.#h('div', 'lsai-job-head');
    head.append(this.#button('lsai-linkbtn lsai-job-text', request, `Open this note${job.page ? ` on "${job.page}"` : ''}`, () => this.#dependencies.editor.openBlock(job.block)));
    const state = job.card ? null : STATE_TEXT[job.state];
    if (state) head.appendChild(this.#h('span', 'lsai-card-state', state));
    row.appendChild(head);
    if (job.card) this.#changes.show(job.card, row);

    if (job.state === 'draft' && job.reply !== undefined) {
      const body = this.#h('div', 'lsai-body lsai-job-reply');
      body.appendChild(renderMarkdown({ doc: this.#dependencies.doc, editor: this.#dependencies.editor }, job.reply));
      row.appendChild(body);
      if (job.warnings?.length) {
        const list = this.#h('ul', 'lsai-warnings');
        for (const warning of job.warnings) list.appendChild(this.#h('li', undefined, `⚠ ${warning}`));
        row.appendChild(list);
      }
    }
    if (job.note) row.appendChild(this.#h('div', 'lsai-card-status', job.note));

    const status = this.#h('div', 'lsai-card-status');
    const actions = this.#h('div', 'lsai-card-actions');
    const takeAction = (decision: 'apply' | 'reject' | 'run'): void => void this.#decide(job, decision, row, status);
    if (job.chatId && job.state !== 'queued') actions.appendChild(this.#button('lsai-linkbtn lsai-job-chat', 'Open chat', 'See how this answer came about, or carry on from it', () => this.#dependencies.openChat(job.chatId as string)));
    if (job.state === 'draft') {
      actions.append(this.#button('lsai-reject', 'Reject', 'Throw this draft away', () => takeAction('reject')), this.#button('lsai-apply', 'Apply', 'Save this as a reply to your note', () => takeAction('apply')));
    } else if (job.state === 'backlog' || job.state === 'failed') {
      actions.append(this.#button('lsai-reject', 'Dismiss', 'Leave this request unanswered', () => takeAction('reject')), this.#button('lsai-apply', 'Run', 'Send this request to the model', () => takeAction('run')));
    }
    row.append(actions, status);
    return row;
  }
}
