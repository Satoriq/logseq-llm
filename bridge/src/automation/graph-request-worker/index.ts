import { safeException } from '../../observability/bridge-logger/graph-exception.ts';
import { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import { INBOX_CHAT_ID } from '../../../../core/src/contracts/fixed-chats.ts';
import { messageText } from '../../chats/chat-store/index.ts';
import { TurnError } from '../../chats/turn-runner/index.ts';
import type { StartTurnInput } from '../../chats/turn-runner/index.ts';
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
import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';
import { hasTag, loadJobs, replyJob, oneLineText, requestPrompt, changesApplied } from './inbox-job-records.ts';
import type { FoundRef } from './inbox-job-records.ts';

export type { FoundRef } from './inbox-job-records.ts';

export type { Job, JobState, WorkerDeps } from './types.ts';

/**
 * @ai in your notes. The panel reports changed blocks by id; the bridge reads them itself and
 * ignores what the AI wrote. Each request gets a normal chat for history, but does not open the
 * panel. The model has read tools only, and its completed answer is written beneath the source
 * note. Jobs are kept solely to deduplicate unchanged notes across graph events and restarts.
 */

const MAX_CHAT_TITLE_CHARS = 60;

/** Carries only pre-direct-reply Inbox items to the panel (same id as the plugin contract). */
export { INBOX_CHAT_ID };

/** Keeps a word boundary on both sides, so an address like me@ai.dev doesn't count. */
const MENTION_RE = /(^|[\s([{"'])@ai(?![\w@.-]*\w)/i;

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

const NO_MODEL_NOTE = 'No model is chosen for @ai. Pick one in Settings, then edit the note to ask again.';

const HIDDEN_NOTE_NOTE = 'Your privacy rules hide this note from this model.';

/** A running answer: its job, the chat it happens in and how many changes the user has applied. */
type RunningAnswer = {
  job: Job;
  chatId: string;
  turnId: string;
  provider: Provider;
  changed: number;
};

export class Worker {
  #dependencies: WorkerDeps;
  #jobs: Job[] | null = null;
  /** Reads of the graph, one after another, so a block reported twice is only seen once. */
  #checks: Promise<void> = Promise.resolve();
  #running = 0;

  constructor(dependencies: WorkerDeps) {
    this.#dependencies = dependencies;
  }

  async #allJobs(): Promise<Job[]> {
    this.#jobs ??= await loadJobs(this.#dependencies.file);
    return this.#jobs;
  }

  async #saveJobs(job?: Job): Promise<void> {
    const all = await this.#allJobs();

    if (all.length > MAX_JOBS) {
      const extra = all.length - MAX_JOBS;
      const closedJobs = all.filter((savedJob) => !isOpenInboxJob(savedJob)).slice(0, extra);
      this.#jobs = all.filter((savedJob) => !closedJobs.includes(savedJob));
    }

    await writeFileAtomic(this.#dependencies.file, `${JSON.stringify(this.#jobs, null, 2)}\n`);

    // Every @ai job: a card that was answered must also leave the Inbox.
    if (job) {
      this.#dependencies.turns
        .eventLog(INBOX_CHAT_ID)
        .append(BRIDGE_EVENT.inboxChanged, { state: job.card ? 'waiting' : job.state });
    }
  }

  /** Migration-era Inbox drafts go with the chat that made them. Direct answers stay deduplicated. */
  async forgetChat(chatId: string): Promise<void> {
    const all = await this.#allJobs();
    const remainingJobs = all.filter((job) => job.flow === 'reply' || job.chatId !== chatId);
    if (remainingJobs.length === all.length) return;

    this.#jobs = remainingJobs;
    await this.#saveJobs();
    this.#dependencies.turns.eventLog(INBOX_CHAT_ID).append(BRIDGE_EVENT.inboxChanged, { state: 'deleted' });
  }

  async #setJobState(job: Job, state: JobState, patch: Partial<Job> = {}): Promise<void> {
    // The note belongs to the state the job is leaving. JSON drops the undefined field when saving.
    Object.assign(job, { note: undefined }, patch, { state, updatedAt: Date.now() });
    await this.#saveJobs(job);
  }

  async inbox(): Promise<Job[]> {
    return (await this.#allJobs()).filter(isOpenInboxJob);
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

    if (typeof modelChoice?.provider !== 'string' || typeof modelChoice.model !== 'string') {
      throw new SettingsError('"worker" needs a provider and a model, or null');
    }

    const selectedModel = { provider: modelChoice.provider, model: modelChoice.model };

    if (!(await pickModel(this.#dependencies.turns.providers(), selectedModel))) {
      throw new SettingsError(`${selectedModel.provider} ${selectedModel.model} isn't available`);
    }

    await this.#dependencies.settings.setWorker(selectedModel);
    return selectedModel;
  }

  // ---------- finding requests ----------

  /**
   * Blocks the panel saw change. They're only ids: what they say is read here.
   * `found` holds what the panel's note index found for each, also ids only.
   */
  changed(uuids: string[], found: ReadonlyMap<string, FoundRef[]> = new Map()): Promise<void> {
    return this.#checkForRequests(uuids, found);
  }

  /**
   * Kept for older panel clients. A direct @ai answer runs only after a fresh block-change event:
   * opening Logseq must not spend on every old note that happens to contain @ai.
   */
  scan(): Promise<void> {
    return Promise.resolve();
  }

  #checkForRequests(uuids: string[], found: ReadonlyMap<string, FoundRef[]>): Promise<void> {
    const run = async (): Promise<void> => {
      if (uuids.length === 0 || !this.#dependencies.writable || !(await this.target())) return;

      await this.#dependencies.ensureGraph();

      for (const node of await this.#dependencies.reader.byUuids(uuids)) {
        await this.#add(node, node.uuid ? found.get(node.uuid.toLowerCase()) : undefined);
      }

      this.#scheduleJobs();
    };

    const currentCheck = this.#checks.then(run);
    this.#checks = currentCheck.catch((error) => log.warn('could not check for @ai requests', safeException(error)));
    return this.#checks;
  }

  async #add(node: GNode, found: FoundRef[] | undefined): Promise<void> {
    if (!node.uuid || isPage(node) || node.createdFromProperty !== null || !mentionsAi(node.title)) return;

    const chain = chainOf(node);
    // What the AI wrote, or anything on a page it wrote, isn't a request: its own words must not start it again.
    const aiTag = this.#dependencies.aiTag.toLowerCase();
    const { actions } = this.#dependencies;
    if ([node, ...chain].some((part) => hasTag(part, aiTag) || actions.recentlyWritten?.(part.id))) return;

    const job = replyJob({ node, uuid: node.uuid.toLowerCase(), chain, found: found ?? [] });
    const allJobs = await this.#allJobs();
    if (allJobs.some((savedJob) => savedJob.key === job.key)) return;

    allJobs.push(job);
    await this.#saveJobs(job);
  }

  // ---------- answering them ----------

  #scheduleJobs(): void {
    void this.#startQueuedJobs().catch((error) =>
      log.error('Could not load queued @ai requests', safeException(error)),
    );
  }

  async #startQueuedJobs(): Promise<void> {
    for (const job of await this.#allJobs()) {
      if (this.#running >= MAX_RUNNING) return;
      if (job.flow !== 'reply' || job.state !== 'queued') continue;

      this.#running++;
      // At once, or the next look through the list would start it again.
      job.state = 'working';
      void this.#answerJob(job)
        .catch(async (error: unknown) => {
          log.error('@ai request failed', safeException(error));
          await this.#setJobState(job, 'failed', {
            note: error instanceof TurnError ? error.message : 'Something went wrong. See the bridge log.',
          });
        })
        .finally(() => {
          this.#running--;
          this.#scheduleJobs();
        })
        .catch((error) => log.error('Could not save a failed @ai request', safeException(error)));
    }
  }

  /** Why this model may not read the note, checked again now in case the note or the model changed. */
  async #refusal(job: Job, provider: Provider): Promise<string | null> {
    const node = (await this.#dependencies.reader.byUuids([job.block]))[0];
    if (!node) return 'The note is gone.';

    const { visibility } = this.#dependencies.policy.evaluate({ node, chain: chainOf(node) });
    if (visibility === 'hidden') return 'Your privacy rules hide this note from every model.';

    if (!visibleTo(visibility, provider.locality)) {
      return `This note is private, and ${provider.label} is a cloud model. Pick a local model for @ai in Settings, then edit the note to ask again.`;
    }

    return null;
  }

  async #answerJob(job: Job): Promise<void> {
    const target = await this.target();
    if (!target) return this.#setJobState(job, 'failed', { note: NO_MODEL_NOTE });

    const { provider } = target;
    await this.#dependencies.ensureGraph();
    const refusal = await this.#refusal(job, provider);
    if (refusal) return this.#setJobState(job, 'failed', { note: refusal });

    const note = await this.#dependencies.read(job.block, provider.locality);
    if (note.sentUuids.length === 0) return this.#setJobState(job, 'failed', { note: HIDDEN_NOTE_NOTE });

    const chat = await this.#dependencies.store.create(oneLineText(job).slice(0, MAX_CHAT_TITLE_CHARS));
    await this.#setJobState(job, 'working', { chatId: chat.id });
    const request = await this.#turnRequest(job, target, note.text);
    const changes = this.#followChanges(job, chat.id);

    try {
      const { turnId, done } = await this.#dependencies.turns.start(chat.id, request);
      await this.#dependencies.audit.record({
        kind: 'tool',
        chatId: chat.id,
        turnId,
        tool: 'worker',
        locality: provider.locality,
        sentUuids: note.sentUuids,
        hiddenCount: note.hiddenCount,
      });
      await done;
      return await this.#finishJob({ job, chatId: chat.id, turnId, provider, changed: changes.applied() });
    } finally {
      changes.stop();
    }
  }

  async #turnRequest(
    job: Job,
    { provider, model }: { provider: Provider; model: string },
    noteText: string,
  ): Promise<StartTurnInput> {
    const { settings } = this.#dependencies;
    const web = provider.webSearch === true && (await settings.workerWeb());
    return {
      text: requestPrompt(job, noteText),
      display: `${job.page ? `On "${job.page}": ` : ''}${oneLineText(job)}`,
      providerId: provider.id,
      model,
      effort: 'auto',
      contextUuids: job.context,
      mode: 'worker',
      web,
      options: { auto: await settings.workerAuto() },
      ...(job.found ? { retrieved: job.found } : {}),
    };
  }

  #updateCard(job: Job, chatId: string, card: Job['card']): void {
    void this.#setJobState(job, 'working', { card, chatId }).catch((error) =>
      log.error('Could not save an @ai approval card', safeException(error)),
    );
  }

  /**
   * A change gets the same card as in a chat. Nothing has to show this chat, so the worker
   * watches it (approvals need a watcher) and copies a waiting card into the job: the Inbox
   * shows it there, with Apply and Reject.
   */
  #followChanges(job: Job, chatId: string): { applied: () => number; stop: () => void } {
    let appliedCount = 0;
    const detachUi = this.#dependencies.approvals.uiAttach(chatId);
    const unsubscribe = this.#dependencies.turns.eventLog(chatId).subscribe((event) => {
      if (event.type === 'approval.request' && event.data.auto !== true) {
        this.#updateCard(job, chatId, event.data);
      }

      if (event.type !== 'approval.resolved') return;
      if (event.data.outcome === 'applied') appliedCount += 1;
      if (job.card?.id === event.data.id) this.#updateCard(job, chatId, undefined);
    });
    return {
      applied: () => appliedCount,
      stop: () => {
        unsubscribe();
        detachUi();
      },
    };
  }

  /**
   * A completed answer is written directly under its source note. When the request changed
   * notes, a reply that can't be written (the note itself was deleted, say) doesn't undo that.
   */
  async #finishJob({ job, chatId, turnId, provider, changed }: RunningAnswer): Promise<void> {
    Object.assign(job, { card: undefined });
    const reply = await this.#finishedReply(chatId, turnId);

    if (reply === null) {
      return changed > 0
        ? this.#setJobState(job, 'applied', {
            note: `${changesApplied(changed)}; ${provider.label} didn't finish its reply. Open the chat to see why.`,
          })
        : this.#setJobState(job, 'failed', {
            note: `${provider.label} didn't finish this. Open the chat to see why, then edit the note to ask again.`,
          });
    }

    try {
      await this.#writeReply(job, { text: reply, chatId });
    } catch (error) {
      const reason = (error as Error).message;
      if (changed === 0) return this.#setJobState(job, 'failed', { note: `Not saved: ${reason}` });

      return this.#setJobState(job, 'applied', {
        note: `${changesApplied(changed)}; the reply wasn't written: ${reason}`,
      });
    }
  }

  /** The turn's answer, or null when it is empty or stopped early. */
  async #finishedReply(chatId: string, turnId: string): Promise<string | null> {
    const message = (await this.#dependencies.store.messages(chatId)).findLast(
      (candidate) => candidate.role === 'assistant' && candidate.meta?.turnId === turnId,
    );
    const reply = message ? messageText(message).trim() : '';
    return reply !== '' && message?.meta?.stopReason === 'end' ? reply : null;
  }

  async #writeReply(job: Job, { text, chatId }: { text: string; chatId: string }): Promise<void> {
    const createdBlockUuids = await this.#dependencies.actions.postReply(job.block, text, job.comment);
    await this.#setJobState(job, 'applied');
    await this.#auditReply({ chatId, outcome: 'applied', targetUuids: [job.block, ...createdBlockUuids] });
  }

  async #auditReply(reply: { chatId: string; outcome: string; targetUuids: string[] }): Promise<void> {
    await this.#dependencies.audit.record({ kind: 'write', tool: 'worker_reply', ...reply });
  }

  /** Your answer from the Inbox. */
  async decide(jobId: string, decision: 'apply' | 'reject' | 'run'): Promise<void> {
    const job = (await this.#allJobs()).find((candidateJob) => candidateJob.id === jobId);

    if (!job || !isOpenInboxJob(job)) {
      throw new TurnError(HTTP_STATUS.notFound, 'that request is no longer in the Inbox');
    }

    if (decision === 'reject') return this.#rejectJob(job);
    if (decision === 'run') return this.#runJob(job);

    return this.#applyDraft(job);
  }

  async #rejectJob(job: Job): Promise<void> {
    if (job.state === 'working' || job.state === 'applying') {
      throw new TurnError(HTTP_STATUS.conflict, 'that request is being worked on');
    }

    await this.#setJobState(job, 'rejected');
    await this.#auditReply({ chatId: job.chatId ?? 'bridge', outcome: 'rejected', targetUuids: [job.block] });
  }

  async #runJob(job: Job): Promise<void> {
    if (job.state !== 'backlog' && job.state !== 'failed') {
      throw new TurnError(HTTP_STATUS.conflict, 'that request is not waiting to run');
    }

    // An old queued Inbox request now uses the safe direct-answer flow too.
    await this.#setJobState(job, 'queued', { flow: 'reply' });
    this.#scheduleJobs();
  }

  async #applyDraft(job: Job): Promise<void> {
    if (job.state !== 'draft' || !job.reply) throw new TurnError(HTTP_STATUS.conflict, 'that request has no draft yet');

    const { reply, chatId = 'bridge' } = job;
    await this.#setJobState(job, 'applying');

    try {
      await this.#writeReply(job, { text: reply, chatId });
    } catch (error) {
      // The draft stays, so you can try again or reject it.
      await this.#setJobState(job, 'draft', { note: `Not saved: ${(error as Error).message}` });
    }
  }
}
