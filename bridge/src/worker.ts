import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { Approvals } from './approvals.ts';
import type { AuditLog } from './audit.ts';
import { messageText } from './chats/store.ts';
import type { ChatStore, Locality } from './chats/store.ts';
import { TurnError } from './chats/turns.ts';
import type { TurnRunner } from './chats/turns.ts';
import { writeFileAtomic } from './config.ts';
import { chainOf, isPage } from './graph/entity.ts';
import type { GNode } from './graph/entity.ts';
import type { GraphReader } from './graph/reader.ts';
import { log } from './log.ts';
import { visibleTo } from './policy/policy.ts';
import type { Policy } from './policy/policy.ts';
import { pickModel } from './providers/types.ts';
import type { Provider } from './providers/types.ts';
import { SettingsError } from './settings.ts';
import type { ModelChoice, Settings } from './settings.ts';
import type { ToolOutput } from './tools/registry.ts';
import type { GraphActions } from './tools/write.ts';

/**
 * @ai in your notes. The panel reports changed blocks by id; the bridge reads them itself and
 * ignores what the AI wrote. Each request runs as its own chat. The model can read, and change
 * notes through the same cards as anywhere, shown in the Inbox as nothing has to have the chat
 * open; your @ai boxes decide which of those skip the card. If it changed nothing, its reply is
 * a draft, which only your Apply writes, as a reply to the note. Drafts are kept in a file, so
 * they don't depend on a running turn and survive a restart.
 */

/** Carries Inbox changes to the panel (the same id is in plugin/src/types.ts). */
export const INBOX_CHAT_ID = '00000000-0000-4000-8000-0000000000a3';
export const MENTION = '@ai';
/** Keeps a word boundary on both sides, so an address like me@ai.dev doesn't count. */
const MENTION_RE = /(^|[\s([{"'])@ai(?![\w@.-]*\w)/i;
const COMMENT_TAG = 'comment';
const COMMENTS_TAG = 'comments';
/** How far back the scan looks when the panel connects. */
const SCAN_MS = 7 * 24 * 60 * 60_000;
const MAX_JOBS = 300;
/** One waiting for your answer shouldn't hold up the rest. */
const MAX_RUNNING = 3;

export function mentionsAi(text: string): boolean {
  return MENTION_RE.test(text);
}

export function workerPrompt(): string {
  return (
    '# @ai request\n\n' +
    'The user wrote this request in their notes, not in a chat. If it asks you to change the notes, do it with the tools, and say briefly what you did: ' +
    'each change goes through the approval it always does, and your reply then stays in this chat. ' +
    'Otherwise just answer. They will read your reply as a draft and, if they apply it, it is saved word for word as a reply to that note, ' +
    'so write only the reply, in Markdown, with no greeting and no mention of a draft.'
  );
}

export type JobState = 'backlog' | 'queued' | 'working' | 'draft' | 'applying' | 'applied' | 'rejected' | 'failed';

/** Only these show in the Inbox. */
const OPEN: readonly JobState[] = ['backlog', 'queued', 'working', 'draft', 'applying', 'failed'];

export type Job = {
  id: string;
  /** The block and its text: an unchanged request isn't answered twice. */
  key: string;
  block: string;
  page: string;
  text: string;
  comment: boolean;
  /** The block or page around it, for the model. Ids only. */
  context: string[];
  state: JobState;
  createdAt: number;
  updatedAt: number;
  chatId?: string;
  reply?: string;
  warnings?: string[];
  /** A change waiting for your answer. */
  card?: Record<string, unknown>;
  /** Why it stopped, or why it's waiting. */
  note?: string;
};

export type WorkerDeps = {
  file: string;
  store: ChatStore;
  turns: TurnRunner;
  settings: Settings;
  audit: AuditLog;
  reader: GraphReader;
  policy: Policy;
  ensureGraph: () => Promise<void>;
  /** The block as this model may see it. */
  read: (uuid: string, locality: Locality) => Promise<ToolOutput>;
  actions: GraphActions;
  approvals: Approvals;
  writable: boolean;
  aiTag: string;
};

export class Worker {
  #d: WorkerDeps;
  #jobs: Job[] | null = null;
  /** Reads of the graph, one after another, so a block reported twice is only seen once. */
  #checks: Promise<void> = Promise.resolve();
  #running = 0;

  constructor(deps: WorkerDeps) {
    this.#d = deps;
  }

  async #all(): Promise<Job[]> {
    if (this.#jobs) return this.#jobs;
    let jobs: Job[] = [];
    try {
      const parsed = JSON.parse(await readFile(this.#d.file, 'utf8')) as unknown;
      if (Array.isArray(parsed)) jobs = parsed as Job[];
    } catch {
      // No file yet, or a damaged one: an empty Inbox loses nothing that was written.
    }
    for (const j of jobs) {
      delete j.card;
      if (j.state === 'queued' || j.state === 'working' || j.state === 'applying') {
        j.state = 'backlog';
        j.note = 'The bridge restarted before this was finished.';
      }
    }
    this.#jobs = jobs;
    return jobs;
  }

  async #save(job?: Job): Promise<void> {
    const all = await this.#all();
    if (all.length > MAX_JOBS) {
      const extra = all.length - MAX_JOBS;
      const closed = all.filter((j) => !OPEN.includes(j.state)).slice(0, extra);
      this.#jobs = all.filter((j) => !closed.includes(j));
    }
    await writeFileAtomic(this.#d.file, `${JSON.stringify(this.#jobs, null, 2)}\n`);
    if (job) this.#d.turns.eventLog(INBOX_CHAT_ID).append('inbox.changed', { state: job.card ? 'waiting' : job.state });
  }

  async #set(job: Job, state: JobState, patch: Partial<Job> = {}): Promise<void> {
    delete job.note;
    Object.assign(job, patch, { state, updatedAt: Date.now() });
    await this.#save(job);
  }

  async inbox(): Promise<Job[]> {
    return (await this.#all()).filter((j) => OPEN.includes(j.state));
  }

  // ---------- which model ----------

  /** Null: off, or the model you chose isn't available. */
  async target(): Promise<{ provider: Provider; model: string } | null> {
    const want = await this.#d.settings.worker();
    return want === null ? null : pickModel(this.#d.turns.providers(), want);
  }

  async set(raw: unknown): Promise<ModelChoice | null> {
    if (raw === null || raw === 'off') {
      await this.#d.settings.setWorker(null);
      return null;
    }
    const t = raw as Partial<ModelChoice> | null;
    if (typeof t?.provider !== 'string' || typeof t.model !== 'string') throw new SettingsError('"worker" needs a provider and a model, or null');
    const value = { provider: t.provider, model: t.model };
    if (!(await pickModel(this.#d.turns.providers(), value))) throw new SettingsError(`${value.provider} ${value.model} isn't available`);
    await this.#d.settings.setWorker(value);
    return value;
  }

  // ---------- finding requests ----------

  /** Blocks the panel saw change. They're only ids: what they say is read here. */
  changed(uuids: string[]): Promise<void> {
    return this.#check(uuids, 'queued');
  }

  /** What was written while nothing was listening. It waits for your Run, so old notes don't start spending on their own. */
  async scan(): Promise<void> {
    await this.#d.ensureGraph();
    const uuids = await this.#d.reader.changedWith(MENTION, Date.now() - SCAN_MS);
    await this.#check(uuids, 'backlog');
  }

  #check(uuids: string[], state: 'queued' | 'backlog'): Promise<void> {
    const run = async (): Promise<void> => {
      if (uuids.length === 0 || !this.#d.writable || !(await this.target())) return;
      await this.#d.ensureGraph();
      for (const node of await this.#d.reader.byUuids(uuids)) await this.#add(node, state);
      void this.#pump();
    };
    const next = this.#checks.then(run);
    this.#checks = next.catch((err: unknown) => log.warn('could not check for @ai requests', { error: (err as Error).message }));
    return this.#checks;
  }

  async #add(node: GNode, state: 'queued' | 'backlog'): Promise<void> {
    if (!node.uuid || isPage(node) || node.createdFromProperty !== null || !mentionsAi(node.title)) return;
    const chain = chainOf(node);
    // What the AI wrote, or anything on a page it wrote, isn't a request: its own words must not start it again.
    const ai = this.#d.aiTag.toLowerCase();
    if ([node, ...chain].some((n) => n.tags.some((t) => t.title.toLowerCase() === ai))) return;
    const block = node.uuid.toLowerCase();
    const key = createHash('sha256').update(`${block}\n${node.title}`).digest('hex');
    const all = await this.#all();
    if (all.some((j) => j.key === key)) return;

    const hasTag = (n: GNode | undefined, tag: string): boolean => n?.tags.some((t) => t.title.toLowerCase() === tag) === true;
    const comment = hasTag(node, COMMENT_TAG) || hasTag(chain[0], COMMENTS_TAG);
    // A comment is about what its comments area hangs from; a block, about what it sits under.
    const around = (comment ? chain[1] : chain[0])?.uuid;
    const now = Date.now();
    const job: Job = {
      id: randomUUID(),
      key,
      block,
      page: chain.at(-1)?.title ?? '',
      text: node.title,
      comment,
      context: around ? [around.toLowerCase()] : [],
      state,
      createdAt: now,
      updatedAt: now,
    };
    all.push(job);
    await this.#save(job);
  }

  // ---------- answering them ----------

  async #pump(): Promise<void> {
    for (const job of await this.#all()) {
      if (this.#running >= MAX_RUNNING) return;
      if (job.state !== 'queued') continue;
      this.#running++;
      // At once, or the next look through the list would start it again.
      job.state = 'working';
      void this.#answer(job)
        .catch(async (err: unknown) => {
          log.error('@ai request failed', { error: (err as Error).message });
          await this.#set(job, 'failed', { note: err instanceof TurnError ? err.message : 'Something went wrong. See the bridge log.' });
        })
        .finally(() => {
          this.#running--;
          void this.#pump();
        });
    }
  }

  /** Why this model may not read the note, checked again now in case the note or the model changed. */
  async #refusal(job: Job, provider: Provider): Promise<string | null> {
    const node = (await this.#d.reader.byUuids([job.block]))[0];
    if (!node) return 'The note is gone.';
    const { visibility } = this.#d.policy.evaluate({ node, chain: chainOf(node) });
    if (visibility === 'hidden') return 'Your privacy rules hide this note from every model.';
    if (!visibleTo(visibility, provider.locality)) return `This note is private, and ${provider.label} is a cloud model. Pick a local model for @ai in Settings, then press Run.`;
    return null;
  }

  async #answer(job: Job): Promise<void> {
    const target = await this.target();
    if (!target) return this.#set(job, 'failed', { note: 'No model is chosen for @ai. Pick one in Settings, then press Run.' });
    const { provider, model } = target;
    await this.#d.ensureGraph();
    const refusal = await this.#refusal(job, provider);
    if (refusal) return this.#set(job, 'failed', { note: refusal });

    const request = await this.#d.read(job.block, provider.locality);
    if (request.sentUuids.length === 0) return this.#set(job, 'failed', { note: 'Your privacy rules hide this note from this model.' });
    const short = job.text.replace(/\s+/g, ' ').trim().slice(0, 60);
    const chat = await this.#d.store.create(short);
    await this.#set(job, 'working', { chatId: chat.id });
    const text = `A request from the user's notes${job.page ? `, on the page "${job.page}"` : ''}:\n<request>\n${request.text}\n</request>`;
    const shown = `${job.page ? `On "${job.page}": ` : ''}${job.text.replace(/\s+/g, ' ').trim()}`;
    const auto = await this.#d.settings.workerAuto();
    const web = provider.webSearch === true && (await this.#d.settings.workerWeb());
    let changed = 0;
    // Cards go to the Inbox, so one can show without this chat being open anywhere.
    const leave = this.#d.approvals.uiAttach(chat.id);
    const stopFollowing = this.#d.turns.eventLog(chat.id).subscribe((ev) => {
      if (ev.type === 'approval.request' && ev.data.auto !== true) void this.#set(job, 'working', { card: ev.data, chatId: chat.id });
      if (ev.type === 'approval.resolved') {
        if (ev.data.outcome === 'applied') changed++;
        if (job.card?.id === ev.data.id) {
          delete job.card;
          void this.#set(job, 'working', { chatId: chat.id });
        }
      }
    });
    try {
      const { turnId, done } = await this.#d.turns.start(chat.id, { text, display: shown, providerId: provider.id, model, effort: 'auto', contextUuids: job.context, mode: 'worker', web, options: { auto } });
      await this.#d.audit.record({ kind: 'tool', chatId: chat.id, turnId, tool: 'worker', locality: provider.locality, sentUuids: request.sentUuids, hiddenCount: request.hiddenCount });
      await done;
      return await this.#finish(job, chat.id, turnId, provider, changed, auto.writes);
    } finally {
      stopFollowing();
      leave();
    }
  }

  /** Changes made are the answer, and the reply stays in the chat. If there were none, the reply is the draft. */
  async #finish(job: Job, chatId: string, turnId: string, provider: Provider, changed: number, autoWrites: boolean): Promise<void> {
    delete job.card;
    if (changed > 0) return this.#set(job, 'applied');
    const answer = (await this.#d.store.messages(chatId)).findLast((m) => m.role === 'assistant' && m.meta?.turnId === turnId);
    const reply = answer ? messageText(answer).trim() : '';
    if (reply === '' || answer?.meta?.stopReason !== 'end') {
      return this.#set(job, 'failed', { note: `${provider.label} didn't finish this. Open the chat to see why, or press Run to try again.` });
    }
    const warnings = await this.#d.actions.replyWarnings(reply, { locality: provider.locality });
    await this.#set(job, 'draft', { reply, warnings });
    // A reply is a new block too, so your @ai "writes" box covers it, unless there's something to warn about.
    if (autoWrites && warnings.length === 0) await this.decide(job.id, 'apply');
  }

  /** Your answer from the Inbox. */
  async decide(id: string, decision: 'apply' | 'reject' | 'run'): Promise<void> {
    const job = (await this.#all()).find((j) => j.id === id);
    if (!job || !OPEN.includes(job.state)) throw new TurnError(404, 'that request is no longer in the Inbox');
    if (decision === 'reject') {
      if (job.state === 'working' || job.state === 'applying') throw new TurnError(409, 'that request is being worked on');
      await this.#set(job, 'rejected');
      await this.#d.audit.record({ kind: 'write', chatId: job.chatId ?? 'bridge', tool: 'worker_reply', outcome: 'rejected', targetUuids: [job.block] });
      return;
    }
    if (decision === 'run') {
      if (job.state !== 'backlog' && job.state !== 'failed') throw new TurnError(409, 'that request is not waiting to run');
      await this.#set(job, 'queued');
      void this.#pump();
      return;
    }
    if (job.state !== 'draft' || !job.reply) throw new TurnError(409, 'that request has no draft yet');
    await this.#set(job, 'applying');
    try {
      const created = await this.#d.actions.postReply(job.block, job.reply, job.comment);
      await this.#set(job, 'applied');
      await this.#d.audit.record({ kind: 'write', chatId: job.chatId ?? 'bridge', tool: 'worker_reply', outcome: 'applied', targetUuids: [job.block, ...created] });
    } catch (err) {
      // The draft stays, so you can try again or reject it.
      await this.#set(job, 'draft', { note: `Not saved: ${(err as Error).message}` });
    }
  }
}
