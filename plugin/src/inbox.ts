import type { BridgeClient } from './bridge';
import { ChangeCards } from './changes';
import { icon } from './icons';
import { renderMarkdown } from './render';
import type { EditorPort, Job } from './types';

/**
 * Requests you wrote in your notes with @ai. They come here wherever you are in the panel: what's
 * running, and drafts waiting for Apply, which only then go into the graph as a reply.
 * Built with createElement/textContent only (see render.ts for the rules).
 */

export type InboxDeps = {
  doc: Document;
  bridge: () => BridgeClient | null;
  editor: EditorPort;
  openChat: (id: string) => void;
  /** The list changed. */
  onChange: () => void;
  closed: () => boolean;
  setClosed: (closed: boolean) => void;
};

const STATE_TEXT: Partial<Record<Job['state'], string>> = {
  queued: 'Waiting…',
  working: 'Working…',
  applying: 'Saving…',
  backlog: 'Found while nothing was listening',
  failed: "Didn't finish",
};

export class Inbox {
  readonly root: HTMLElement;
  #d: InboxDeps;
  #list: HTMLElement;
  #count: HTMLElement;
  #jobs: Job[] = [];
  /** The change a request is waiting on: the same card as in a chat. */
  #changes: ChangeCards;

  constructor(deps: InboxDeps) {
    this.#d = deps;
    this.#changes = new ChangeCards({ doc: deps.doc, bridge: deps.bridge, onChange: () => undefined });
    this.root = this.#h('div', `lsai-inbox${deps.closed() ? ' lsai-collapsed' : ''}`);
    this.root.hidden = true;
    const head = this.#button('lsai-inbox-head', '', 'Show or hide the Inbox', () => this.#d.setClosed(this.root.classList.toggle('lsai-collapsed')));
    this.#count = this.#h('span', 'lsai-hint');
    head.append(this.#h('strong', undefined, 'Inbox'), this.#count, icon(deps.doc, 'chevron', 14));
    this.#list = this.#h('div', 'lsai-inbox-list');
    this.root.append(head, this.#list);
  }

  /** The draft waiting on this chat, if any. */
  draftFor(chatId: string | null): Job | null {
    return this.#jobs.find((j) => j.state === 'draft' && j.chatId === chatId) ?? null;
  }

  async decide(job: Job, decision: 'apply' | 'reject' | 'run'): Promise<void> {
    const jobs = await this.#d.bridge()?.decideInbox(job.id, decision);
    if (jobs) this.#show(jobs);
  }

  #h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
    const e = this.#d.doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  #button(cls: string, text: string, title: string, onClick: () => void): HTMLButtonElement {
    const b = this.#h('button', cls, text);
    b.type = 'button';
    b.title = title;
    b.addEventListener('click', (e) => {
      e.preventDefault();
      onClick();
    });
    return b;
  }

  async refresh(): Promise<void> {
    const jobs = await this.#d.bridge()?.inbox().catch(() => null);
    if (jobs) this.#show(jobs);
  }

  #show(jobs: Job[]): void {
    this.#jobs = jobs;
    this.root.hidden = jobs.length === 0;
    this.#count.textContent = String(jobs.length);
    this.#changes.clear();
    this.#list.replaceChildren(...jobs.map((j) => this.#row(j)));
    this.#d.onChange();
  }

  async #decide(job: Job, decision: 'apply' | 'reject' | 'run', row: HTMLElement, status: HTMLElement): Promise<void> {
    for (const b of row.querySelectorAll('button')) b.disabled = true;
    try {
      await this.decide(job, decision);
    } catch (err) {
      status.textContent = (err as Error).message;
      for (const b of row.querySelectorAll('button')) b.disabled = false;
    }
  }

  #row(job: Job): HTMLElement {
    const row = this.#h('div', `lsai-job lsai-job-${job.state}`);
    row.dataset.job = job.id;
    const request = job.text.replace(/\s+/g, ' ').trim();
    const head = this.#h('div', 'lsai-job-head');
    head.append(this.#button('lsai-linkbtn lsai-job-text', request, `Open this note${job.page ? ` on "${job.page}"` : ''}`, () => this.#d.editor.openBlock(job.block)));
    const state = job.card ? null : STATE_TEXT[job.state];
    if (state) head.appendChild(this.#h('span', 'lsai-card-state', state));
    row.appendChild(head);
    if (job.card) this.#changes.show(job.card, row);

    if (job.state === 'draft' && job.reply !== undefined) {
      const body = this.#h('div', 'lsai-body lsai-job-reply');
      body.appendChild(renderMarkdown({ doc: this.#d.doc, editor: this.#d.editor }, job.reply));
      row.appendChild(body);
      if (job.warnings?.length) {
        const list = this.#h('ul', 'lsai-warnings');
        for (const w of job.warnings) list.appendChild(this.#h('li', undefined, `⚠ ${w}`));
        row.appendChild(list);
      }
    }
    if (job.note) row.appendChild(this.#h('div', 'lsai-card-status', job.note));

    const status = this.#h('div', 'lsai-card-status');
    const actions = this.#h('div', 'lsai-card-actions');
    const act = (decision: 'apply' | 'reject' | 'run'): void => void this.#decide(job, decision, row, status);
    if (job.chatId && job.state !== 'queued') actions.appendChild(this.#button('lsai-linkbtn lsai-job-chat', 'Open chat', 'See how this answer came about, or carry on from it', () => this.#d.openChat(job.chatId as string)));
    if (job.state === 'draft') {
      actions.append(this.#button('lsai-reject', 'Reject', 'Throw this draft away', () => act('reject')), this.#button('lsai-apply', 'Apply', 'Save this as a reply to your note', () => act('apply')));
    } else if (job.state === 'backlog' || job.state === 'failed') {
      actions.append(this.#button('lsai-reject', 'Dismiss', 'Leave this request unanswered', () => act('reject')), this.#button('lsai-apply', 'Run', 'Send this request to the model', () => act('run')));
    }
    row.append(actions, status);
    return row;
  }
}
