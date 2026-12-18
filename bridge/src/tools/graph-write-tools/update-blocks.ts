import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import { plural } from '../../../../core/src/shared/text-format.ts';
import { quoteText } from '../graph-write-text.ts';
import { ToolInputError } from '../tool-contracts/index.ts';
import type { ToolDef } from '../tool-contracts/index.ts';
import type { ApprovalFlow, WriteCall } from './approval-flow.ts';
import { applyInSteps } from './batch-apply.ts';
import { BlockEditPlanner, type BlockEdit } from './block-edit.ts';
import type { GraphWriter } from './graph-writer.ts';
import { MAX_BLOCK_EDITS } from './graph-write-tools-constants.ts';
import { propertyLines, tagsAfter, tagSuffix } from './metadata-preview.ts';
import { metadataOptions } from './property-changes.ts';
import type { Applied, ApplyOpts, Prepared } from './types.ts';

const TOOL_NAME = 'update_blocks';

const EDIT_SCHEMA = objectInput(
  {
    uuid: { type: 'string' },
    content: { type: 'string', description: 'The complete new text of the block (omit to keep the text)' },
    add_tags: {
      type: 'array',
      items: { type: 'string' },
      description: 'Existing tag names to add, without #',
    },
    remove_tags: { type: 'array', items: { type: 'string' }, description: 'Tag names to remove, without #' },
    set_properties: {
      type: 'object',
      description:
        'Property name → new value, e.g. {"priority": "High", "deadline": "2026-11-05 14:00", "rating": 4, "done": true, "project": "[[Alpha]]", "status": "Done"}. ' +
        'Several-value properties take a list: the complete new list. Replaces the current value.',
    },
    remove_properties: {
      type: 'array',
      items: { type: 'string' },
      description: 'Property names to remove from the block',
    },
  },
  ['uuid'],
);

const INPUT_SCHEMA: ToolDef['inputSchema'] = objectInput(
  { edits: { type: 'array', minItems: 1, maxItems: MAX_BLOCK_EDITS, items: EDIT_SCHEMA } },
  ['edits'],
);

function readEdits(rawEdits: unknown): unknown[] {
  if (!Array.isArray(rawEdits) || rawEdits.length === 0) {
    throw new ToolInputError(
      '"edits" must be a non-empty list of {uuid, content?, add_tags?, remove_tags?, set_properties?, remove_properties?}',
    );
  }

  if (rawEdits.length > MAX_BLOCK_EDITS) throw new ToolInputError(`at most ${MAX_BLOCK_EDITS} edits per call`);

  return rawEdits;
}

function blockUuidOf({ node }: BlockEdit): string {
  return (node.uuid as string).toLowerCase();
}

function editDiff(edit: BlockEdit): { before: string; after: string } {
  const { node, content, status, addTags, removeTags } = edit;
  const nextTags = tagsAfter(
    node,
    addTags.map((title) => ({ title, ident: null })),
    removeTags,
  );
  const { before, after } = propertyLines(node, edit);
  const previousStatus = status && node.status ? [`status:: ${node.status}`] : [];
  const nextStatus = status ? [`status:: ${status.title}`] : [];

  return {
    before: [`${node.title}${tagSuffix(node.tags)}`, ...previousStatus, ...before].join('\n'),
    after: [`${content ?? node.title}${tagSuffix(nextTags)}`, ...nextStatus, ...after].join('\n'),
  };
}

function changesProperties({ sets, removals, status, access }: BlockEdit): boolean {
  return sets.length > 0 || removals.length > 0 || status !== null || access !== null;
}

function cardTitle(edits: readonly BlockEdit[]): string {
  const editedBlocks = edits.length === 1 ? 'a block' : `${edits.length} blocks`;
  if (edits.some((edit) => edit.content !== null)) return `Edit ${editedBlocks}`;

  const changesTags = edits.some((edit) => edit.addTags.length > 0 || edit.removeTags.length > 0);
  const changed = [changesTags ? 'tags' : '', edits.some(changesProperties) ? 'properties' : ''].filter(Boolean);
  return `Change ${changed.join(' and ')} on ${editedBlocks}`;
}

function cardTarget(edits: readonly BlockEdit[]): string {
  const pages = [...new Set(edits.map((edit) => edit.page))];
  const place = pages.length === 1 ? `on page "${pages[0]}"` : `on ${pages.length} pages`;
  const [edit] = edits;
  return edit && edits.length === 1 ? `${quoteText(edit.node.title)} ${place}` : place;
}

async function applyEdit(writer: GraphWriter, edit: BlockEdit, failurePrefix: string): Promise<void> {
  const uuid = blockUuidOf(edit);
  const changes: Record<string, string> = {
    ...(edit.content === null ? {} : { content: edit.content }),
    ...(await metadataOptions(writer, edit)),
  };

  if (Object.keys(changes).length > 0) {
    await writer.apply(['upsert', 'block'], { uuid, ...changes }, `${failurePrefix}: `);
  }

  if (edit.status) {
    await writer.apply(['upsert', 'task'], { uuid, status: edit.status.token }, `${failurePrefix} (status): `);
  }
}

async function applyEdits(writer: GraphWriter, edits: readonly BlockEdit[], applyOptions: ApplyOpts): Promise<Applied> {
  const total = edits.length;
  await applyInSteps(edits, applyOptions, (edit, doneCount) =>
    applyEdit(writer, edit, `${doneCount} of ${total} edits applied, then`),
  );
  const targetUuids = edits.map(blockUuidOf);
  return {
    summary: `edited ${total} block(s): ${targetUuids.map((uuid) => `[id:${uuid}]`).join(', ')}`,
    short: `edited ${total} ${plural(total, 'block')}`,
    targetUuids,
  };
}

async function prepareEdits(call: WriteCall): Promise<Prepared> {
  const rawEdits = readEdits(call.toolArguments.edits);
  const planner = new BlockEditPlanner(call, await call.notes.reader.properties());
  const edits = await planner.planAll(rawEdits);
  const targetUuids = edits.map(blockUuidOf);
  return {
    approval: {
      tool: TOOL_NAME,
      title: cardTitle(edits),
      target: cardTarget(edits),
      body: { kind: 'diffs', items: edits.map(editDiff) },
      warnings: planner.warnings,
    },
    targetUuids,
    ownTargets: targetUuids,
    apply: (applyOptions) => applyEdits(call.writer, edits, applyOptions),
  };
}

export function updateBlocksTool(approvals: ApprovalFlow): ToolDef {
  return {
    name: TOOL_NAME,
    kind: 'write',
    description:
      `Propose changing one or more blocks (not their children): new text, tags to add or remove, and properties to set or remove ` +
      `(e.g. translate several lines, drop a tag, set priority or a deadline, mark a task done with status). ` +
      `Tags show at the end of block lines as #tag. Only existing properties can be set; list_properties shows names, types and choices. ` +
      `Put all related edits in ONE call (up to ${MAX_BLOCK_EDITS}). The user sees before/after for each.`,
    inputSchema: INPUT_SCHEMA,
    label: ({ edits }) =>
      Array.isArray(edits) && edits.length > 1 ? `proposing ${edits.length} edits` : 'proposing an edit',
    run: approvals.runner(TOOL_NAME, prepareEdits),
  };
}
