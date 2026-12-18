import { ChangeCards } from '../approval-cards/index';
import { createButton } from '../../shared/dom/buttons.ts';
import { classNames } from '../../shared/dom/class-names.ts';
import { Component } from '../../shared/dom/component.ts';
import { setChildren, updateElement, createElement } from '../../shared/dom/element.ts';
import { icon } from '../../shared/icon-library/index';
import { renderMarkdown } from '../../shared/markdown-renderer/index';
import type { Job } from '../../contracts/plugin-contracts';
import type { BridgeClient } from '../../transport/bridge-client/index';
import { draftReply, jobActions, jobChatId, jobStateText, requestText, type InboxDecision } from './inbox-job-view.ts';
import { INBOX_CLASS, INBOX_ICON, INBOX_TEXT, jobStateClass } from './inbox-view-constants.ts';
import type { InboxDeps } from './types';

export type { InboxDeps } from './types';
export type { InboxDecision } from './inbox-job-view.ts';

type InboxBridge = Pick<BridgeClient, 'inbox' | 'decideInbox'>;

/** A request's row and the line that says why a decision failed. */
type JobRow = { root: HTMLElement; status: HTMLElement };

/**
 * Requests you wrote in your notes with @ai. They come here wherever you are in the panel: what's
 * running, and drafts waiting for Apply, which only then go into the graph as a reply.
 */
export class Inbox extends Component {
  readonly #dependencies: InboxDeps;
  readonly #list: HTMLElement;
  readonly #count: HTMLElement;
  /** The change a request is waiting on: the same card as in a chat. */
  readonly #changes: ChangeCards;
  #jobs: Job[] = [];
  #revision = 0;

  constructor(dependencies: InboxDeps) {
    const { doc } = dependencies;
    super(
      createElement(doc, 'div', {
        className: classNames(INBOX_CLASS.root, { [INBOX_CLASS.collapsed]: dependencies.closed() }),
        hidden: true,
      }),
    );
    this.#dependencies = dependencies;
    this.#changes = new ChangeCards({ doc, bridge: dependencies.bridge, onChange: () => undefined });
    this.#count = createElement(doc, 'span', { className: INBOX_CLASS.count });
    this.#list = createElement(doc, 'div', { className: INBOX_CLASS.list });
    const header = createButton(doc, {
      className: INBOX_CLASS.head,
      title: INBOX_TEXT.toggleTitle,
      content: [
        createElement(doc, 'strong', { text: INBOX_TEXT.title }),
        this.#count,
        icon(doc, INBOX_ICON.name, INBOX_ICON.size),
      ],
      signal: this.signal,
      onClick: () => dependencies.setClosed(this.root.classList.toggle(INBOX_CLASS.collapsed)),
    });
    this.root.append(header, this.#list);
  }

  /** The draft waiting on this chat, if any. */
  draftFor(chatId: string | null): Job | null {
    return this.#jobs.find((job) => job.state === 'draft' && job.chatId === chatId) ?? null;
  }

  async decide(job: Job, decision: InboxDecision): Promise<void> {
    const bridge = this.#inboxBridge();
    if (!bridge) return;

    this.#showJobs(await bridge.decideInbox(job.id, decision));
  }

  async refresh(): Promise<void> {
    const bridge = this.#inboxBridge();
    // A browser-local chat client has no Bridge Inbox: the area stays hidden.
    const revision = ++this.#revision;

    try {
      const jobs = bridge ? await bridge.inbox() : [];
      if (revision === this.#revision) this.#showJobs(jobs);
    } catch {
      if (!this.signal.aborted && revision === this.#revision) this.#dependencies.onWarning(INBOX_TEXT.refreshFailed);
    }
  }

  override destroy(): void {
    super.destroy();
    this.#changes.clear();
  }

  #inboxBridge(): InboxBridge | null {
    const bridge = this.#dependencies.bridge() as Partial<InboxBridge> | null;
    return typeof bridge?.inbox === 'function' && typeof bridge.decideInbox === 'function'
      ? (bridge as InboxBridge)
      : null;
  }

  #showJobs(jobs: Job[]): void {
    if (this.signal.aborted) return;

    this.#revision += 1;
    this.#jobs = jobs;
    updateElement(this.root, { hidden: jobs.length === 0 });
    updateElement(this.#count, { text: String(jobs.length) });
    this.#changes.clear();
    setChildren(
      this.#list,
      jobs.map((job) => this.#createJobRow(job)),
    );
    this.#dependencies.onChange();
  }

  async #submitDecision(job: Job, decision: InboxDecision, row: JobRow): Promise<void> {
    const { root, status } = row;
    const buttons = [...root.querySelectorAll('button')];
    for (const button of buttons) button.disabled = true;

    try {
      await this.decide(job, decision);
    } catch (error) {
      updateElement(status, { text: (error as Error).message });
      for (const button of buttons) button.disabled = false;
    }
  }

  #createJobRow(job: Job): HTMLElement {
    const { doc } = this.#dependencies;
    const root = createElement(doc, 'div', {
      className: `${INBOX_CLASS.job} ${jobStateClass(job.state)}`,
      dataset: { job: job.id },
    });
    const row: JobRow = { root, status: createElement(doc, 'div', { className: INBOX_CLASS.status }) };
    root.append(this.#createJobHead(job));
    if (job.card) this.#changes.show(job.card, root);

    root.append(...this.#createDraft(job));
    if (job.note) root.append(createElement(doc, 'div', { className: INBOX_CLASS.status, text: job.note }));

    root.append(this.#createActions(job, row), row.status);
    return root;
  }

  #createJobHead(job: Job): HTMLElement {
    const { doc, editor } = this.#dependencies;
    const state = jobStateText(job);
    return createElement(doc, 'div', {
      className: INBOX_CLASS.jobHead,
      children: [
        createButton(doc, {
          className: INBOX_CLASS.jobText,
          label: requestText(job.text),
          title: INBOX_TEXT.openNoteTitle(job.page),
          signal: this.signal,
          onClick: () => editor.openBlock(job.block),
        }),
        state === null ? null : createElement(doc, 'span', { className: INBOX_CLASS.state, text: state }),
      ],
    });
  }

  /** A draft's reply and its warnings, for review before Apply. */
  #createDraft(job: Job): HTMLElement[] {
    const reply = draftReply(job);
    if (reply === null) return [];

    const { doc, editor } = this.#dependencies;
    const body = createElement(doc, 'div', {
      className: INBOX_CLASS.reply,
      children: [renderMarkdown({ doc, editor }, reply)],
    });
    if (!job.warnings?.length) return [body];

    const warnings = job.warnings.map((warning) => createElement(doc, 'li', { text: INBOX_TEXT.warning(warning) }));
    return [body, createElement(doc, 'ul', { className: INBOX_CLASS.warnings, children: warnings })];
  }

  #createActions(job: Job, row: JobRow): HTMLElement {
    const { doc, openChat } = this.#dependencies;
    const chatId = jobChatId(job);
    const chatLink =
      chatId === null
        ? null
        : createButton(doc, {
            className: INBOX_CLASS.openChat,
            label: INBOX_TEXT.openChat,
            title: INBOX_TEXT.openChatTitle,
            signal: this.signal,
            onClick: () => openChat(chatId),
          });
    const decisions = jobActions(job.state).map((action) =>
      createButton(doc, {
        className: action.className,
        ...INBOX_TEXT.action[action.name],
        signal: this.signal,
        onClick: () => void this.#submitDecision(job, action.decision, row),
      }),
    );
    return createElement(doc, 'div', { className: INBOX_CLASS.actions, children: [chatLink, ...decisions] });
  }
}
