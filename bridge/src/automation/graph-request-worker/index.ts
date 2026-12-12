import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { messageText } from '../../chats/chat-store/index.ts';
import { TurnError } from '../../chats/turn-runner/index.ts';
import { writeFileAtomic } from '../../configuration/bridge-configuration/index.ts';
import { chainOf, isPage } from '../../graph/graph-entities/index.ts';
import type { GNode } from '../../graph/graph-entities/index.ts';
import { log } from '../../observability/bridge-logger/index.ts';
import { visibleTo } from '../../policy/privacy-policy/index.ts';
import { pickModel } from '../../providers/provider-utils.ts';
import type { Provider } from '../../providers/provider-types.ts';
import { SettingsError } from '../../configuration/bridge-settings/index.ts';
import type { ModelChoice } from '../../configuration/bridge-settings/index.ts';
import type { Job, JobState, WorkerDeps } from './types.ts';

export type { Job, JobState, WorkerDeps } from './types.ts';

/**
 * @ai in your notes. The panel reports changed blocks by id; the bridge reads them itself and
 * ignores what the AI wrote. Each request gets a normal chat for history, but does not open the
 * panel. The model has read tools only, and its completed answer is written beneath the source
 * note. Jobs are kept solely to deduplicate unchanged notes across graph events and restarts.
 */

/** Carries only pre-direct-reply Inbox items to the panel (same id as the plugin contract). */
export const INBOX_CHAT_ID = '00000000-0000-4000-8000-0000000000a3';
/** Keeps a word boundary on both sides, so an address like me@ai.dev doesn't count. */
const MENTION_RE = /(^|[\s([{"'])@ai(?![\w@.-]*\w)/i;
const COMMENT_TAG = 'comment';
const COMMENTS_TAG = 'comments';
const MAX_JOBS = 300;
/** Do not let a slow model block every other changed note. */
const MAX_RUNNING = 3;

export function mentionsAi(text: string): boolean {
  return MENTION_RE.test(text);
}

export function workerPrompt(): string {
  return (
    '# @ai note question\n\n' +
    'The user wrote a question in a Logseq note, not in a chat. Answer that question directly from the note content. ' +
    'If the note asks you to change notes (add, edit, tag, move or delete blocks, pages, tasks, tags or properties), do it with your tools: ' +
    'each change waits for the user on a card, unless they let @ai changes apply by themselves. Never change memory. ' +
    'Your entire response is inserted below the source note, so write only the answer in Markdown (for a change, one short line saying what you did), with no greeting and no mention of this instruction, a chat, an Inbox, or a card.'
  );
}

/**
 * Migration-era jobs show in the Inbox, and so does a new @ai job (`flow: 'reply'`) while one of
 * its changes waits for you on a card.
 */
const OPEN: readonly JobState[] = ['backlog', 'queued', 'working', 'draft', 'applying', 'failed'];
const isInboxJob = (job: Job): boolean => job.flow !== 'reply' || job.card !== undefined;
const isOpenInboxJob = (job: Job): boolean => isInboxJob(job) && OPEN.includes(job.state);
export class Worker {
  #dependencies: WorkerDeps;
  #jobs: Job[] | null = null;
  /** Reads of the graph, one after another, so a block reported twice is only seen once. */
  #checks: Promise<void> = Promise.resolve();
  #running = 0;

  constructor(dependencies: WorkerDeps) {
    this.#dependencies = dependencies;
  }

  async #all(): Promise<Job[]> {
    if (this.#jobs) return this.#jobs;
    let jobs: Job[] = [];
    try {
      const parsedJobs = JSON.parse(await readFile(this.#dependencies.file, 'utf8')) as unknown;
      if (Array.isArray(parsedJobs)) jobs = parsedJobs as Job[];
    } catch {
      // No file yet, or a damaged one: a missing dedupe record never loses an answer already written.
    }
    for (const job of jobs) {
      delete job.card;
      if (job.flow === 'reply' && (job.state === 'queued' || job.state === 'working' || job.state === 'applying')) {
        job.state = 'failed';
        job.note = 'The bridge restarted before this answer was finished. Edit the note to ask again.';
      } else if (isInboxJob(job) && (job.state === 'queued' || job.state === 'working' || job.state === 'applying')) {
        job.state = 'backlog';
        job.note = 'The bridge restarted before this was finished.';
      }
    }
    this.#jobs = jobs;
    return jobs;
  }

  async #save(job?: Job): Promise<void> {
    const all = await this.#all();
    if (all.length > MAX_JOBS) {
      const extra = all.length - MAX_JOBS;
      const closedJobs = all.filter((job) => !isOpenInboxJob(job)).slice(0, extra);
      this.#jobs = all.filter((job) => !closedJobs.includes(job));
    }
    await writeFileAtomic(this.#dependencies.file, `${JSON.stringify(this.#jobs, null, 2)}\n`);
    // Every @ai job: a card that was answered must also leave the Inbox.
    if (job) this.#dependencies.turns.eventLog(INBOX_CHAT_ID).append('inbox.changed', { state: job.card ? 'waiting' : job.state });
  }

  /** Migration-era Inbox drafts go with the chat that made them. Direct answers stay deduplicated. */
  async forgetChat(chatId: string): Promise<void> {
    const all = await this.#all();
    const remainingJobs = all.filter((job) => job.flow === 'reply' || job.chatId !== chatId);
    if (remainingJobs.length === all.length) return;
    this.#jobs = remainingJobs;
    await this.#save();
    this.#dependencies.turns.eventLog(INBOX_CHAT_ID).append('inbox.changed', { state: 'deleted' });
  }

  async #set(job: Job, state: JobState, patch: Partial<Job> = {}): Promise<void> {
    delete job.note;
    Object.assign(job, patch, { state, updatedAt: Date.now() });
    await this.#save(job);
  }

  async inbox(): Promise<Job[]> {
    return (await this.#all()).filter(isOpenInboxJob);
  }

  // ---------- which model ----------

  /** Null: off, or the model you chose isn't available. */
  async target(): Promise<{ provider: Provider; model: string } | null> {
    const requestedModel = await this.#dependencies.settings.worker();
    return requestedModel === null ? null : pickModel(this.#dependencies.turns.providers(), requestedModel);
  }

  async set(raw: unknown): Promise<ModelChoice | null> {
    if (raw === null || raw === 'off') {
      await this.#dependencies.settings.setWorker(null);
      return null;
    }
    const modelChoice = raw as Partial<ModelChoice> | null;
    if (typeof modelChoice?.provider !== 'string' || typeof modelChoice.model !== 'string') throw new SettingsError('"worker" needs a provider and a model, or null');
    const selectedModel = { provider: modelChoice.provider, model: modelChoice.model };
    if (!(await pickModel(this.#dependencies.turns.providers(), selectedModel))) throw new SettingsError(`${selectedModel.provider} ${selectedModel.model} isn't available`);
    await this.#dependencies.settings.setWorker(selectedModel);
    return selectedModel;
  }

  // ---------- finding requests ----------

  /**
   * Blocks the panel saw change. They're only ids: what they say is read here.
   * `found` holds what the panel's note index found for each, also ids only.
   */
  changed(uuids: string[], found: ReadonlyMap<string, { uuid: string; ordinal: number }[]> = new Map()): Promise<void> {
    return this.#check(uuids, found);
  }

  /**
   * Kept for older panel clients. A direct @ai answer runs only after a fresh block-change event:
   * opening Logseq must not spend on every old note that happens to contain @ai.
   */
  async scan(): Promise<void> {
    return;
  }

  #check(uuids: string[], found: ReadonlyMap<string, { uuid: string; ordinal: number }[]>): Promise<void> {
    const run = async (): Promise<void> => {
      if (uuids.length === 0 || !this.#dependencies.writable || !(await this.target())) return;
      await this.#dependencies.ensureGraph();
      for (const node of await this.#dependencies.reader.byUuids(uuids)) await this.#add(node, node.uuid ? found.get(node.uuid.toLowerCase()) : undefined);
      void this.#pump();
    };
    const next = this.#checks.then(run);
    this.#checks = next.catch(() => log.warn('could not check for @ai requests'));
    return this.#checks;
  }

  async #add(node: GNode, found: { uuid: string; ordinal: number }[] | undefined): Promise<void> {
    if (!node.uuid || isPage(node) || node.createdFromProperty !== null || !mentionsAi(node.title)) return;
    const chain = chainOf(node);
    // What the AI wrote, or anything on a page it wrote, isn't a request: its own words must not start it again.
    const aiTag = this.#dependencies.aiTag.toLowerCase();
    if ([node, ...chain].some((chainNode) => chainNode.tags.some((tag) => tag.title.toLowerCase() === aiTag))) return;
    const blockUuid = node.uuid.toLowerCase();
    const requestKey = createHash('sha256').update(`${blockUuid}\n${node.title}`).digest('hex');
    const allJobs = await this.#all();
    if (allJobs.some((job) => job.key === requestKey)) return;

    const hasTag = (candidateNode: GNode | undefined, tag: string): boolean => candidateNode?.tags.some((candidateTag) => candidateTag.title.toLowerCase() === tag) === true;
    const comment = hasTag(node, COMMENT_TAG) || hasTag(chain[0], COMMENTS_TAG);
    // A comment is about what its comments area hangs from; a block, about what it sits under.
    const contextualUuid = (comment ? chain[1] : chain[0])?.uuid;
    const now = Date.now();
    const job: Job = {
      id: randomUUID(),
      key: requestKey,
      block: blockUuid,
      page: chain.at(-1)?.title ?? '',
      text: node.title,
      comment,
      context: contextualUuid ? [contextualUuid.toLowerCase()] : [],
      ...(found && found.length > 0 ? { found: found.map((ref) => ({ uuid: ref.uuid, ordinal: ref.ordinal })) } : {}),
      flow: 'reply',
      state: 'queued',
      createdAt: now,
      updatedAt: now,
    };
    allJobs.push(job);
    await this.#save(job);
  }

  // ---------- answering them ----------

  async #pump(): Promise<void> {
    for (const job of await this.#all()) {
      if (this.#running >= MAX_RUNNING) return;
      if (job.flow !== 'reply' || job.state !== 'queued') continue;
      this.#running++;
      // At once, or the next look through the list would start it again.
      job.state = 'working';
      void this.#answer(job)
        .catch(async (error: unknown) => {
          log.error('@ai request failed');
          await this.#set(job, 'failed', { note: error instanceof TurnError ? error.message : 'Something went wrong. See the bridge log.' });
        })
        .finally(() => {
          this.#running--;
          void this.#pump();
        });
    }
  }

  /** Why this model may not read the note, checked again now in case the note or the model changed. */
  async #refusal(job: Job, provider: Provider): Promise<string | null> {
    const node = (await this.#dependencies.reader.byUuids([job.block]))[0];
    if (!node) return 'The note is gone.';
    const { visibility } = this.#dependencies.policy.evaluate({ node, chain: chainOf(node) });
    if (visibility === 'hidden') return 'Your privacy rules hide this note from every model.';
    if (!visibleTo(visibility, provider.locality)) return `This note is private, and ${provider.label} is a cloud model. Pick a local model for @ai in Settings, then edit the note to ask again.`;
    return null;
  }

  async #answer(job: Job): Promise<void> {
    const target = await this.target();
    if (!target) return this.#set(job, 'failed', { note: 'No model is chosen for @ai. Pick one in Settings, then edit the note to ask again.' });
    const { provider, model } = target;
    await this.#dependencies.ensureGraph();
    const refusal = await this.#refusal(job, provider);
    if (refusal) return this.#set(job, 'failed', { note: refusal });

    const noteContext = await this.#dependencies.read(job.block, provider.locality);
    if (noteContext.sentUuids.length === 0) return this.#set(job, 'failed', { note: 'Your privacy rules hide this note from this model.' });
    const chatTitle = job.text.replace(/\s+/g, ' ').trim().slice(0, 60);
    const chat = await this.#dependencies.store.create(chatTitle);
    await this.#set(job, 'working', { chatId: chat.id });
    const promptText = `A question from the user's notes${job.page ? `, on the page "${job.page}"` : ''}:\n<request>\n${noteContext.text}\n</request>`;
    const displayText = `${job.page ? `On "${job.page}": ` : ''}${job.text.replace(/\s+/g, ' ').trim()}`;
    const webSearchEnabled = provider.webSearch === true && (await this.#dependencies.settings.workerWeb());
    const auto = await this.#dependencies.settings.workerAuto();
    let changed = 0;
    // A change gets the same card as in a chat. Nothing has to show this chat, so the worker
    // watches it (approvals need a watcher) and copies a waiting card into the job: the Inbox
    // shows it there, with Apply and Reject.
    const leave = this.#dependencies.approvals.uiAttach(chat.id);
    const stopFollowing = this.#dependencies.turns.eventLog(chat.id).subscribe((event) => {
      if (event.type === 'approval.request' && event.data.auto !== true) void this.#set(job, 'working', { card: event.data, chatId: chat.id });
      if (event.type === 'approval.resolved') {
        if (event.data.outcome === 'applied') changed += 1;
        if (job.card?.id === event.data.id) {
          delete job.card;
          void this.#set(job, 'working', { chatId: chat.id });
        }
      }
    });
    try {
      const { turnId, done } = await this.#dependencies.turns.start(chat.id, { text: promptText, display: displayText, providerId: provider.id, model, effort: 'auto', contextUuids: job.context, mode: 'worker', web: webSearchEnabled, options: { auto }, ...(job.found ? { retrieved: job.found } : {}) });
      await this.#dependencies.audit.record({ kind: 'tool', chatId: chat.id, turnId, tool: 'worker', locality: provider.locality, sentUuids: noteContext.sentUuids, hiddenCount: noteContext.hiddenCount });
      await done;
      return await this.#finish(job, chat.id, turnId, provider, changed);
    } finally {
      stopFollowing();
      leave();
    }
  }

  /**
   * A completed answer is written directly under its source note. When the request changed
   * notes, a reply that can't be written (the note itself was deleted, say) doesn't undo that.
   */
  async #finish(job: Job, chatId: string, turnId: string, provider: Provider, changed: number): Promise<void> {
    delete job.card;
    const assistantMessage = (await this.#dependencies.store.messages(chatId)).findLast((message) => message.role === 'assistant' && message.meta?.turnId === turnId);
    const reply = assistantMessage ? messageText(assistantMessage).trim() : '';
    if (reply === '' || assistantMessage?.meta?.stopReason !== 'end') {
      if (changed > 0) return this.#set(job, 'applied', { note: `${changed} change${changed === 1 ? '' : 's'} applied; ${provider.label} didn't finish its reply. Open the chat to see why.` });
      return this.#set(job, 'failed', { note: `${provider.label} didn't finish this. Open the chat to see why, then edit the note to ask again.` });
    }
    try {
      const createdBlockUuids = await this.#dependencies.actions.postReply(job.block, reply, job.comment);
      await this.#set(job, 'applied');
      await this.#dependencies.audit.record({ kind: 'write', chatId, tool: 'worker_reply', outcome: 'applied', targetUuids: [job.block, ...createdBlockUuids] });
    } catch (error) {
      if (changed > 0) return this.#set(job, 'applied', { note: `${changed} change${changed === 1 ? '' : 's'} applied; the reply wasn't written: ${(error as Error).message}` });
      await this.#set(job, 'failed', { note: `Not saved: ${(error as Error).message}` });
    }
  }

  /** Your answer from the Inbox. */
  async decide(jobId: string, decision: 'apply' | 'reject' | 'run'): Promise<void> {
    const job = (await this.#all()).find((candidateJob) => candidateJob.id === jobId);
    if (!job || !isOpenInboxJob(job)) throw new TurnError(404, 'that request is no longer in the Inbox');
    if (decision === 'reject') {
      if (job.state === 'working' || job.state === 'applying') throw new TurnError(409, 'that request is being worked on');
      await this.#set(job, 'rejected');
      await this.#dependencies.audit.record({ kind: 'write', chatId: job.chatId ?? 'bridge', tool: 'worker_reply', outcome: 'rejected', targetUuids: [job.block] });
      return;
    }
    if (decision === 'run') {
      if (job.state !== 'backlog' && job.state !== 'failed') throw new TurnError(409, 'that request is not waiting to run');
      // An old queued Inbox request now uses the safe direct-answer flow too.
      job.flow = 'reply';
      await this.#set(job, 'queued');
      void this.#pump();
      return;
    }
    if (job.state !== 'draft' || !job.reply) throw new TurnError(409, 'that request has no draft yet');
    await this.#set(job, 'applying');
    try {
      const createdBlockUuids = await this.#dependencies.actions.postReply(job.block, job.reply, job.comment);
      await this.#set(job, 'applied');
      await this.#dependencies.audit.record({ kind: 'write', chatId: job.chatId ?? 'bridge', tool: 'worker_reply', outcome: 'applied', targetUuids: [job.block, ...createdBlockUuids] });
    } catch (error) {
      // The draft stays, so you can try again or reject it.
      await this.#set(job, 'draft', { note: `Not saved: ${(error as Error).message}` });
    }
  }
}
