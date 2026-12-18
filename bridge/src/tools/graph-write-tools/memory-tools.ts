import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import type { GNode } from '../../graph/graph-entities/index.ts';
import { ACCESS_PROPERTY } from '../../policy/privacy-policy/index.ts';
import { tagsIn } from '../graph-write-text.ts';
import { argString, ToolInputError } from '../tool-contracts/index.ts';
import type { ToolDef } from '../tool-contracts/index.ts';
import type { ApprovalFlow, WriteCall } from './approval-flow.ts';
import { accessEntryEdn, findAccessProperty } from './graph-tags.ts';
import {
  LINE_BREAK_WITH_PADDING,
  MAX_MEMORY_LINE_CHARS,
  MAX_TOPIC_CHARS,
  WRITE_CARD_TITLE,
} from './graph-write-tools-constants.ts';
import { applyMemory, MemoryWriteQueue } from './memory-changes.ts';
import type { MemoryChange } from './memory-changes.ts';
import { MemoryEntries } from './memory-entries.ts';
import type { Prepared, WriteToolDeps } from './types.ts';
import { textWarnings } from './written-content.ts';

const REMEMBER_TOOL = 'remember';
const FORGET_TOOL = 'forget';
const HIDES_FROM_CLOUD = 'Cloud models will no longer see this memory: a local model is changing it.';
/** Logseq stores a page link as an id, so putting old text with one back could break the link. */
const PAGE_LINK_START = '[[';

type Memory = NonNullable<WriteToolDeps['memory']>;

const REMEMBER_SCHEMA: ToolDef['inputSchema'] = objectInput(
  {
    text: { type: 'string', description: 'The fact, e.g. "Prefers answers in Ukrainian, short"' },
    topic: {
      type: 'string',
      description:
        'The topic it belongs under, e.g. "How I like answers", "People", "Projects". Use an existing topic\'s exact name when one fits; a new name starts a new topic. A replaced memory stays where it is.',
    },
    replaces: { type: 'string', description: 'Id of the memory this one replaces, from read_memory' },
  },
  ['text'],
);

function readLine(value: string, { name, max }: { name: string; max: number }): string {
  const line = value.replace(LINE_BREAK_WITH_PADDING, ' ').trim();
  if (line === '' || line.length > max) throw new ToolInputError(`a ${name} is one line of 1 to ${max} characters`);

  return line;
}

function readMemoryText(toolArguments: Record<string, unknown>): string {
  const text = argString(toolArguments, 'text', { required: true, max: 2000 });
  return readLine(text, { name: 'memory', max: MAX_MEMORY_LINE_CHARS });
}

function readTopic(toolArguments: Record<string, unknown>): string | null {
  const topic = argString(toolArguments, 'topic', { required: false, max: 300 });
  return topic === undefined ? null : readLine(topic, { name: 'topic', max: MAX_TOPIC_CHARS });
}

/** A local model's memories get ai-access:: local-only, so no cloud model reads them. */
async function localOnlyOptions({ notes, toolContext }: WriteCall): Promise<Record<string, string>> {
  if (toolContext.locality !== 'local') return {};

  const accessProperty = await findAccessProperty(notes.reader);

  if (!accessProperty) {
    throw new ToolInputError(
      `A local model's memory must be marked "${ACCESS_PROPERTY}:: local-only", but this graph has no "${ACCESS_PROPERTY}" property yet.`,
    );
  }

  return { 'update-properties': `{${accessEntryEdn(accessProperty, 'local-only')}}` };
}

async function readChange(memory: Memory, call: WriteCall): Promise<MemoryChange> {
  const { toolArguments, notes } = call;
  const content = readMemoryText(toolArguments);
  const replaces = argString(toolArguments, 'replaces', { required: false, max: 64 })?.toLowerCase();
  const topic = readTopic(toolArguments);
  const entries = await MemoryEntries.read(notes, memory.title);
  const existing = replaces === undefined ? null : await entries.require(replaces);
  if (entries.has(content)) throw new ToolInputError('This is already in memory, word for word.');

  return { entries, content, existing, topic, access: await localOnlyOptions(call) };
}

async function changeWarnings(call: WriteCall, { content, topic, existing }: MemoryChange): Promise<string[]> {
  const { notes, toolContext } = call;
  const warnings = await textWarnings(notes, topic === null ? content : `${topic}\n${content}`);
  if (!existing || toolContext.locality !== 'local') return warnings;

  const { node, chain } = await notes.block(existing.uuid as string);
  return notes.canCloudSee(node, chain) ? [...warnings, HIDES_FROM_CLOUD] : warnings;
}

function memoryTarget({ entries, topic, existing }: MemoryChange, isLocal: boolean): string {
  return [
    `page "${entries.title}"${entries.page ? '' : ' (new page)'}`,
    topic === null || existing ? '' : `topic "${topic}"`,
    isLocal ? 'only local models will see it' : '',
  ]
    .filter((part) => part !== '')
    .join(', ');
}

function memoryCard(change: MemoryChange, warnings: string[], isLocal: boolean): Prepared['approval'] {
  const { content, existing } = change;
  return {
    tool: REMEMBER_TOOL,
    title: existing ? WRITE_CARD_TITLE.updateMemory : WRITE_CARD_TITLE.remember,
    target: memoryTarget(change, isLocal),
    body: existing
      ? { kind: 'diffs', items: [{ before: existing.title, after: content }] }
      : { kind: 'text', text: content },
    warnings,
  };
}

/** A tag in text takes effect once the user edits that block, so a memory that names one gets a card. */
function namesNoTags({ content, topic }: MemoryChange): boolean {
  return tagsIn(`${topic ?? ''}\n${content}`).length === 0;
}

/** Undo can put this back exactly: there is nothing to restore, or only plain text. */
function canRestore(existing: GNode | null): boolean {
  return existing === null || !existing.title.includes(PAGE_LINK_START);
}

async function prepareRemember(memory: Memory, writes: MemoryWriteQueue, call: WriteCall): Promise<Prepared> {
  const { toolContext } = call;
  const change = await readChange(memory, call);
  const { entries, existing } = change;
  const warnings = await changeWarnings(call, change);
  const isPlain = warnings.length === 0 && namesNoTags(change) && canRestore(existing);
  const isSilent = isPlain && (await memory.savesSilently?.(toolContext)) === true;

  return {
    approval: {
      ...memoryCard(change, warnings, toolContext.locality === 'local'),
      ...(isSilent ? { undoable: true } : {}),
    },
    isSilent,
    targetUuids: entries.page?.uuid ? [entries.page.uuid] : [],
    ...(existing?.uuid ? { ownTargets: [existing.uuid.toLowerCase()] } : {}),
    apply: () =>
      writes.run(async () => {
        const { undo, ...applied } = await applyMemory(call, change).finally(() => memory.invalidate());
        if (!undo) return applied;

        return { ...applied, undo: () => writes.run(() => undo().finally(() => memory.invalidate())) };
      }),
  };
}

async function prepareForget(memory: Memory, { toolArguments, writer, notes }: WriteCall): Promise<Prepared> {
  const uuid = argString(toolArguments, 'uuid', { required: true, max: 64 }).toLowerCase();
  const entries = await MemoryEntries.read(notes, memory.title);
  const node = await entries.require(uuid);
  return {
    approval: {
      tool: FORGET_TOOL,
      title: WRITE_CARD_TITLE.forgetMemory,
      target: `page "${entries.title}"`,
      body: { kind: 'remove', text: `- ${node.title}` },
      warnings: [],
    },
    targetUuids: [uuid],
    ownTargets: [uuid],
    apply: async () => {
      await writer.apply(['remove', 'block'], { uuid });
      memory.invalidate();
      return { summary: 'removed the memory', short: 'forgotten', targetUuids: [uuid] };
    },
  };
}

export function rememberTool(approvals: ApprovalFlow, memory: Memory): ToolDef {
  const writes = new MemoryWriteQueue();
  return {
    name: REMEMBER_TOOL,
    kind: 'write',
    description:
      "Save one lasting fact or preference to the user's AI memory page, so later chats know it. One short line, phrased as a fact, under a topic. " +
      'To change an existing memory, give its id as "replaces". It is either saved at once, with an Undo for the user, or shown on a card to approve; the result says which happened.',
    inputSchema: REMEMBER_SCHEMA,
    label: ({ replaces }) => (replaces ? 'updating a memory' : 'saving to memory'),
    run: approvals.runner(REMEMBER_TOOL, (call) => prepareRemember(memory, writes, call)),
  };
}

export function forgetTool(approvals: ApprovalFlow, memory: Memory): ToolDef {
  return {
    name: FORGET_TOOL,
    kind: 'write',
    description:
      "Remove one memory from the user's AI memory page (by its id from read_memory), e.g. when it's wrong or outdated. The user approves it.",
    inputSchema: objectInput({ uuid: { type: 'string' } }, ['uuid']),
    label: () => 'removing a memory',
    run: approvals.runner(FORGET_TOOL, (call) => prepareForget(memory, call)),
  };
}
