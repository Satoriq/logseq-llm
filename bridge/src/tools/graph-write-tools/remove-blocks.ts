import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import type { GNode } from '../../graph/graph-entities/index.ts';
import { plural } from '../../../../core/src/shared/text-format.ts';
import { ToolInputError } from '../tool-contracts/index.ts';
import type { ToolDef } from '../tool-contracts/index.ts';
import type { ApprovalFlow, WriteCall } from './approval-flow.ts';
import type { GraphWriter } from './graph-writer.ts';
import { MAX_REMOVE, WRITE_CARD_TITLE } from './graph-write-tools-constants.ts';
import { hiddenDeletionWarnings, PageTree, previewDeletion, type DeletionPreview } from './page-tree.ts';
import type { Applied, Prepared } from './types.ts';
import type { NoteEntry, VisibleNotes } from './visible-notes.ts';

const TOOL_NAME = 'remove_blocks';

function pageOf({ chain }: NoteEntry): GNode {
  return chain.at(-1) as GNode;
}

/** A block under another listed block goes with it, so it's deleted and counted once. */
async function readRoots(notes: VisibleNotes, uuids: unknown): Promise<NoteEntry[]> {
  if (!Array.isArray(uuids) || uuids.length === 0 || uuids.length > MAX_REMOVE) {
    throw new ToolInputError(`"uuids" must be a list of 1 to ${MAX_REMOVE} block ids`);
  }

  const requested = new Set(uuids.map((uuid) => String(uuid).toLowerCase()));
  const entries = await notes.blocks([...requested]);
  return entries.filter(
    ({ chain }) => !chain.some((ancestor) => ancestor.uuid && requested.has(ancestor.uuid.toLowerCase())),
  );
}

function groupByPage(roots: readonly NoteEntry[]): NoteEntry[][] {
  const rootsByPageId = new Map<number, NoteEntry[]>();

  for (const root of roots) {
    const pageId = pageOf(root).id;
    rootsByPageId.set(pageId, [...(rootsByPageId.get(pageId) ?? []), root]);
  }

  return [...rootsByPageId.values()];
}

/** In page order, however the model listed them, so the card reads like the page. */
async function previewPage(notes: VisibleNotes, page: GNode, roots: readonly NoteEntry[]): Promise<DeletionPreview[]> {
  const tree = await PageTree.read(notes.reader, page.id);
  const pageOrder = tree.descendants({ node: page, chain: [] }).map(({ node }) => node.id);

  const rankOf = (root: NoteEntry): number => {
    const index = pageOrder.indexOf(root.node.id);
    return index === -1 ? pageOrder.length : index;
  };

  return roots
    .toSorted((left, right) => rankOf(left) - rankOf(right))
    .map((root) => previewDeletion(notes, tree, root));
}

/** Everything that would go, including blocks the AI can't see. */
async function previewRoots(notes: VisibleNotes, groups: readonly NoteEntry[][]): Promise<DeletionPreview> {
  const previews: DeletionPreview[] = [];

  for (const roots of groups) {
    const page = pageOf(roots[0] as NoteEntry);
    if (groups.length > 1) previews.push({ lines: [`${page.title}:`], nodes: [], hiddenCount: 0 });

    previews.push(...(await previewPage(notes, page, roots)));
  }

  return {
    lines: previews.flatMap(({ lines }) => lines),
    nodes: previews.flatMap(({ nodes }) => nodes),
    hiddenCount: previews.reduce((total, { hiddenCount }) => total + hiddenCount, 0),
  };
}

/**
 * The CLI reports any id it's given as deleted, so a block that's gone has to be caught here.
 * Ids come fresh from the uuids the card was built from: a card can wait a long time.
 */
async function applyRemoval(writer: GraphWriter, rootUuids: string[], blockCount: number): Promise<Applied> {
  const liveNodes = await writer.dependencies.reader.byUuids(rootUuids);

  if (liveNodes.length !== rootUuids.length) {
    throw new Error(
      `${rootUuids.length - liveNodes.length} of these blocks are already gone, so nothing was deleted. Read the page again first.`,
    );
  }

  await writer.apply(['remove', 'block'], { id: `[${liveNodes.map((node) => node.id).join(',')}]` });
  return {
    summary: `deleted ${blockCount} block(s)`,
    short: `deleted ${blockCount} ${plural(blockCount, 'block')}`,
    targetUuids: rootUuids,
  };
}

async function prepareRemoval({ toolArguments, writer, notes }: WriteCall): Promise<Prepared> {
  const roots = await readRoots(notes, toolArguments.uuids);
  const groups = groupByPage(roots);
  const { lines, nodes, hiddenCount } = await previewRoots(notes, groups);
  const rootUuids = roots.map(({ node }) => (node.uuid as string).toLowerCase());
  return {
    approval: {
      tool: TOOL_NAME,
      title: WRITE_CARD_TITLE.deleteBlocks(nodes.length),
      target: groups.length === 1 ? `on page "${pageOf(roots[0] as NoteEntry).title}"` : `on ${groups.length} pages`,
      body: { kind: 'remove', text: lines.join('\n') },
      warnings: hiddenDeletionWarnings(hiddenCount),
    },
    targetUuids: rootUuids,
    ownTargets: nodes.flatMap(({ uuid }) => (uuid ? [uuid.toLowerCase()] : [])),
    apply: () => applyRemoval(writer, rootUuids, nodes.length),
  };
}

export function removeBlocksTool(approvals: ApprovalFlow): ToolDef {
  return {
    name: TOOL_NAME,
    kind: 'write',
    description:
      'Propose deleting one or more blocks, each with everything under it. Put all the blocks in ONE call. ' +
      'The user sees exactly what would be deleted and must approve it.',
    inputSchema: objectInput(
      { uuids: { type: 'array', minItems: 1, maxItems: MAX_REMOVE, items: { type: 'string' } } },
      ['uuids'],
    ),
    label: () => 'proposing a deletion',
    run: approvals.runner(TOOL_NAME, prepareRemoval),
  };
}
