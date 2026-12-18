import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import type { GNode } from '../../graph/graph-entities/index.ts';
import { plural } from '../../../../core/src/shared/text-format.ts';
import { ToolInputError } from '../tool-contracts/index.ts';
import type { ToolDef } from '../tool-contracts/index.ts';
import type { ApprovalFlow, WriteCall } from './approval-flow.ts';
import { applyInSteps } from './batch-apply.ts';
import { MAX_REMOVE, MAX_REMOVED_PAGE_TITLE_CHARS, WRITE_CARD_TITLE } from './graph-write-tools-constants.ts';
import { hiddenDeletionWarnings, PageTree, previewDeletion, type DeletionPreview } from './page-tree.ts';
import type { Applied, ApplyOpts, Prepared } from './types.ts';
import type { VisibleNotes } from './visible-notes.ts';

const TOOL_NAME = 'remove_pages';

const INPUT_SCHEMA: ToolDef['inputSchema'] = objectInput(
  {
    pages: { type: 'array', minItems: 1, maxItems: MAX_REMOVE, items: { type: 'string', maxLength: 200 } },
  },
  ['pages'],
);

function readPageTitle(pageTitle: unknown): string {
  if (typeof pageTitle !== 'string') throw new ToolInputError('each item in "pages" must be a page title');

  const title = pageTitle.trim();
  if (title === '') throw new ToolInputError('page titles must not be empty');

  if (pageTitle.length > MAX_REMOVED_PAGE_TITLE_CHARS) {
    throw new ToolInputError('page titles must be at most 200 characters');
  }

  if (pageTitle.includes('\0')) throw new ToolInputError('page titles must not contain a NUL byte');

  return title;
}

/**
 * Resolves the titles now, so the card names a stable, visible page rather than trusting text
 * supplied by the model. A duplicate is one deletion, just as duplicate block ids are.
 */
async function readPages(notes: VisibleNotes, titles: unknown): Promise<GNode[]> {
  if (!Array.isArray(titles) || titles.length === 0 || titles.length > MAX_REMOVE) {
    throw new ToolInputError(`"pages" must be a list of 1 to ${MAX_REMOVE} page titles`);
  }

  const pagesById = new Map<number, GNode>();

  for (const rawTitle of titles) {
    const title = readPageTitle(rawTitle);
    const page = await notes.findPage(title);
    // Hidden and missing stay indistinguishable, including at this destructive boundary.
    if (!page) throw new ToolInputError(`No page named "${title}".`);

    if (!pagesById.has(page.id)) pagesById.set(page.id, page);
  }

  return [...pagesById.values()];
}

async function previewPages(notes: VisibleNotes, pages: readonly GNode[]): Promise<DeletionPreview[]> {
  const previews: DeletionPreview[] = [];

  for (const page of pages) {
    const tree = await PageTree.read(notes.reader, page.id);
    previews.push(previewDeletion(notes, tree, { node: page, chain: [] }));
  }

  return previews;
}

/**
 * A card can wait while pages are renamed, removed, or newly hidden. Checks all targets before
 * changing any one of them, so an old card cannot hit a replacement page.
 */
async function requireUnchangedPages(notes: VisibleNotes, pages: readonly GNode[]): Promise<void> {
  const currentPages = await Promise.all(pages.map((page) => notes.findPage(page.title)));

  if (currentPages.some((current, index) => current?.id !== pages[index]?.id)) {
    throw new Error(
      'One or more pages changed, are already gone, or are no longer visible, so nothing was deleted. Read the pages again first.',
    );
  }
}

async function applyRemoval(
  { writer, notes }: WriteCall,
  pages: readonly GNode[],
  applyOptions: ApplyOpts,
): Promise<Omit<Applied, 'targetUuids'>> {
  await requireUnchangedPages(notes, pages);
  const count = pages.length;

  await applyInSteps(pages, applyOptions, async (page, doneCount) => {
    // No --force: Logseq keeps this in its recycle bin.
    await writer.apply(['remove', 'page'], { id: String(page.id) }, `${doneCount} of ${count} pages deleted, then: `);
  });

  const summary = `deleted ${count} ${plural(count, 'page')}`;
  return { summary, short: summary };
}

async function prepareRemoval(call: WriteCall): Promise<Prepared> {
  const pages = await readPages(call.notes, call.toolArguments.pages);
  const previews = await previewPages(call.notes, pages);
  const targetUuids = pages.flatMap(({ uuid }) => (uuid === null ? [] : [uuid.toLowerCase()]));
  return {
    approval: {
      tool: TOOL_NAME,
      title: WRITE_CARD_TITLE.deletePages(pages.length),
      target: pages.length === 1 ? `page "${pages[0]?.title ?? ''}"` : `${pages.length} pages`,
      body: { kind: 'remove', text: previews.flatMap(({ lines }) => lines).join('\n') },
      warnings: hiddenDeletionWarnings(previews.reduce((total, { hiddenCount }) => total + hiddenCount, 0)),
    },
    targetUuids,
    apply: async (applyOptions) => ({ ...(await applyRemoval(call, pages, applyOptions)), targetUuids }),
  };
}

export function removePagesTool(approvals: ApprovalFlow): ToolDef {
  return {
    name: TOOL_NAME,
    kind: 'write',
    description:
      'Propose deleting one or more whole pages, including their blocks. Give page titles in one call. ' +
      "The user sees exactly what would be deleted and must approve it. Deleted pages go to Logseq's recycle bin, not permanent deletion.",
    inputSchema: INPUT_SCHEMA,
    label: () => 'proposing page deletion',
    run: approvals.runner(TOOL_NAME, prepareRemoval),
  };
}
