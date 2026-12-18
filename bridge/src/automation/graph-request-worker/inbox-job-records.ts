import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { GNode } from '../../graph/graph-entities/index.ts';
import type { Job, JobState } from './types.ts';
import { plural } from '../../../../core/src/shared/text-format.ts';
import { WHITESPACE_RUN } from '../../../../core/src/shared/text-patterns.ts';

/** Pure decisions about @ai jobs, and how they are loaded after a restart. */

const COMMENT_TAG = 'comment';

const COMMENTS_TAG = 'comments';

export type FoundRef = { uuid: string; ordinal: number };

const ACTIVE: readonly JobState[] = ['queued', 'working', 'applying'];

const INTERRUPTED_REPLY_NOTE = 'The bridge restarted before this answer was finished. Edit the note to ask again.';

const INTERRUPTED_JOB_NOTE = 'The bridge restarted before this was finished.';

export function hasTag(node: GNode | undefined, title: string): boolean {
  return node?.tags.some((tag) => tag.title.toLowerCase() === title) === true;
}

/** What was running when the bridge stopped is not running any more. */
function afterRestart(savedJob: Job): Job {
  const job = { ...savedJob };
  delete job.card;
  if (!ACTIVE.includes(job.state)) return job;

  return job.flow === 'reply'
    ? { ...job, state: 'failed', note: INTERRUPTED_REPLY_NOTE }
    : { ...job, state: 'backlog', note: INTERRUPTED_JOB_NOTE };
}

export async function loadJobs(file: string): Promise<Job[]> {
  try {
    const savedJobs = JSON.parse(await readFile(file, 'utf8')) as unknown;
    return Array.isArray(savedJobs) ? (savedJobs as Job[]).map(afterRestart) : [];
  } catch {
    // No file yet, or a damaged one: a missing dedupe record never loses an answer already written.
    return [];
  }
}

export function replyJob(request: { node: GNode; uuid: string; chain: GNode[]; found: readonly FoundRef[] }): Job {
  const { node, uuid, chain, found } = request;
  const comment = hasTag(node, COMMENT_TAG) || hasTag(chain[0], COMMENTS_TAG);
  // A comment is about what its comments area hangs from; a block, about what it sits under.
  const contextualUuid = (comment ? chain[1] : chain[0])?.uuid;
  const now = Date.now();
  return {
    id: randomUUID(),
    key: createHash('sha256').update(`${uuid}\n${node.title}`).digest('hex'),
    block: uuid,
    page: chain.at(-1)?.title ?? '',
    text: node.title,
    comment,
    context: [...new Set([contextualUuid, chain.at(-1)?.uuid].flatMap((id) => (id ? [id.toLowerCase()] : [])))],
    ...(found.length > 0 ? { found: found.map((ref) => ({ uuid: ref.uuid, ordinal: ref.ordinal })) } : {}),
    flow: 'reply',
    state: 'queued',
    createdAt: now,
    updatedAt: now,
  };
}

export function oneLineText(job: Job): string {
  return job.text.replace(WHITESPACE_RUN, ' ').trim();
}

export function requestPrompt(job: Job, noteText: string): string {
  const place = job.page ? `, on the page "${job.page}"` : '';
  return `A question from the user's notes${place}:\n<request>\n${noteText}\n</request>`;
}

export function changesApplied(count: number): string {
  return `${count} ${plural(count, 'change')} applied`;
}
