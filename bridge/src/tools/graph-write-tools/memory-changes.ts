import type { GNode } from '../../graph/graph-entities/index.ts';
import { tagsEdn } from '../graph-write-text.ts';
import type { WriteCall } from './approval-flow.ts';
import { MemoryEntries } from './memory-entries.ts';
import type { Applied } from './types.ts';

const EDITED_SINCE = 'This memory was changed since, so it was left as it is. You can edit it on the memory page.';

export type MemoryChange = {
  entries: MemoryEntries;
  content: string;
  /** The memory this one replaces. */
  existing: GNode | null;
  topic: string | null;
  /** Keeps a local model's memory away from cloud models. */
  access: Record<string, string>;
};

/** Runs memory writes one after another: a model can save two at once, and both may need the same new topic. */
export class MemoryWriteQueue {
  #last: Promise<unknown> = Promise.resolve();

  run<Result>(write: () => Promise<Result>): Promise<Result> {
    const result = this.#last.then(write);
    this.#last = result.catch(() => undefined);
    return result;
  }
}

export async function applyMemory(call: WriteCall, change: MemoryChange): Promise<Applied> {
  return change.existing ? replaceMemory(call, change, change.existing) : addMemory(call, change);
}

async function replaceMemory({ writer, notes }: WriteCall, change: MemoryChange, existing: GNode): Promise<Applied> {
  const uuid = (existing.uuid as string).toLowerCase();
  await writer.apply(['upsert', 'block'], { uuid, content: change.content, ...change.access });
  const saved = await savedText(notes, uuid);

  return {
    summary: `updated the memory [id:${uuid}]`,
    short: 'memory updated',
    targetUuids: [uuid],
    undo: async () => {
      await requireUnchanged(notes, uuid, saved);
      await writer.apply(['upsert', 'block'], { uuid, content: existing.title });
    },
  };
}

async function addMemory(call: WriteCall, change: MemoryChange): Promise<Applied> {
  const { writer, notes, aiTag } = call;
  // Read again: the card may have waited, or another memory may just have created the topic.
  const entries = await MemoryEntries.read(notes, change.entries.title);

  if (!entries.page) {
    // The page carries the AI tag once; its memories don't each need it.
    await writer.apply(
      ['upsert', 'page'],
      { page: entries.title, ...(aiTag ? { 'update-tags': tagsEdn([aiTag.title]) } : {}) },
      "couldn't create the memory page: ",
    );
  }

  const topic = change.topic === null ? null : await ensureTopic(call, change, entries);
  const place = topic ? { 'target-uuid': topic.uuid } : { 'target-page': entries.title };
  const cliResult = await writer.apply(['upsert', 'block'], {
    ...place,
    pos: 'last-child',
    content: change.content,
    ...change.access,
  });
  const uuids = await writer.resultUuids(cliResult);
  const [uuid] = uuids;

  return {
    summary: `saved to memory${uuid ? ` [id:${uuid}]` : ''}`,
    short: 'remembered',
    targetUuids: uuids,
    created: topic?.isNew ? [topic.uuid, ...uuids] : uuids,
    ...(uuid ? { undo: await removal(call, { uuid, newTopic: topic?.isNew ? topic.uuid : null }) } : {}),
  };
}

type Topic = { uuid: string; isNew: boolean };

async function ensureTopic({ writer }: WriteCall, change: MemoryChange, entries: MemoryEntries): Promise<Topic> {
  const name = change.topic as string;
  const found = entries.topic(name)?.uuid;
  if (found) return { uuid: found.toLowerCase(), isNew: false };

  const cliResult = await writer.apply(
    ['upsert', 'block'],
    { 'target-page': entries.title, pos: 'last-child', content: name, ...change.access },
    "couldn't create the topic: ",
  );
  const [uuid] = await writer.resultUuids(cliResult);
  if (!uuid) throw new Error('Logseq did not say where the new topic is.');

  return { uuid: uuid.toLowerCase(), isNew: true };
}

/** Takes the memory away again, and the topic it started if nothing else was added there. */
async function removal(
  { writer, notes }: WriteCall,
  { uuid, newTopic }: { uuid: string; newTopic: string | null },
): Promise<() => Promise<void>> {
  const saved = await savedText(notes, uuid);

  return async () => {
    await requireUnchanged(notes, uuid, saved);
    await writer.apply(['remove', 'block'], { uuid });

    if (newTopic && !(await hasBlocksUnder(notes, newTopic))) {
      await writer.apply(['remove', 'block'], { uuid: newTopic });
    }
  };
}

async function hasBlocksUnder(notes: WriteCall['notes'], uuid: string): Promise<boolean> {
  const { node, chain } = await notes.block(uuid);
  const blocks = await notes.reader.pageBlocks((chain.at(-1) as GNode).id);
  return blocks.some((block) => block.parentId === node.id && block.createdFromProperty === null);
}

/** Logseq can store text differently from what was sent, so Undo compares with what it stored. */
async function savedText(notes: WriteCall['notes'], uuid: string): Promise<string> {
  return (await notes.block(uuid)).node.title;
}

async function requireUnchanged(notes: WriteCall['notes'], uuid: string, saved: string): Promise<void> {
  const [node] = await notes.reader.byUuids([uuid]);
  if (!node || node.title !== saved || (await hasBlocksUnder(notes, uuid))) throw new Error(EDITED_SINCE);
}
