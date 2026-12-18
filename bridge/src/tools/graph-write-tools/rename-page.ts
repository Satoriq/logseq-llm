import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import type { GNode } from '../../graph/graph-entities/index.ts';
import { MAX_PAGE_TITLE_CHARS } from '../../../../core/src/shared/text-limits.ts';
import type { EditorActions } from '../editor-actions.ts';
import { argString, ToolInputError } from '../tool-contracts/index.ts';
import type { ToolDef } from '../tool-contracts/index.ts';
import type { ApprovalFlow, WriteCall } from './approval-flow.ts';
import { WRITE_CARD_TITLE } from './graph-write-tools-constants.ts';
import { PageTree } from './page-tree.ts';
import { PRIVACY_TAG_LOCKED } from './tag-tools.ts';
import type { Applied, Prepared } from './types.ts';
import type { NoteEntry, VisibleNotes } from './visible-notes.ts';

const TOOL_NAME = 'rename_page';
const PAGE_TITLE_UNSAFE_CHARACTER = /[\0\r\n]/;

const INPUT_SCHEMA: ToolDef['inputSchema'] = objectInput(
  {
    page: { type: 'string', description: 'Current exact page title' },
    new_title: { type: 'string', description: 'New page title' },
  },
  ['page', 'new_title'],
);

type Titles = { oldTitle: string; newTitle: string };

async function requireFreeTitle(notes: VisibleNotes, page: GNode, newTitle: string): Promise<void> {
  if (newTitle === '' || newTitle.length > MAX_PAGE_TITLE_CHARS || PAGE_TITLE_UNSAFE_CHARACTER.test(newTitle)) {
    throw new ToolInputError('"new_title" must be 1 to 300 characters on one line');
  }

  if (page.title === newTitle) throw new ToolInputError('The page already has that title.');

  const collision = await notes.reader.pageByTitle(newTitle);

  if (collision && collision.id !== page.id) {
    throw new ToolInputError(`A page or graph entity named "${newTitle}" already exists.`);
  }
}

/** A tag is matched by its title wherever it is used, not only on its own page. */
function refusePrivacyTagRename({ policy }: VisibleNotes, page: GNode, newTitle: string): void {
  if (!page.ident?.includes('class/')) return;

  if (policy.tagWrite(page.title) !== 'normal' || policy.tagWrite(newTitle) !== 'normal') {
    throw new ToolInputError(PRIVACY_TAG_LOCKED);
  }
}

/** A page-name change also changes namespace/regex rule matches for every descendant. */
async function checkRename(notes: VisibleNotes, { oldTitle, newTitle }: Titles): Promise<GNode> {
  const page = await notes.page(oldTitle);
  await requireFreeTitle(notes, page, newTitle);
  refusePrivacyTagRename(notes, page, newTitle);

  const renamedPage = { ...page, title: newTitle, name: newTitle.toLowerCase() };
  const afterRename = (node: GNode): GNode => (node.id === page.id ? renamedPage : node);
  const root: NoteEntry = { node: page, chain: [] };
  const tree = await PageTree.read(notes.reader, page.id);

  for (const entry of [root, ...tree.descendants(root)]) {
    if (!notes.canSee(entry.node, entry.chain)) {
      throw new ToolInputError('This page contains a block this AI cannot see, so it cannot safely rename the page.');
    }

    if (!notes.keepsPrivacy(entry, { node: afterRename(entry.node), chain: entry.chain.map(afterRename) })) {
      throw new ToolInputError(
        'This page name would loosen the privacy scope of the page or one of its blocks, so it is not allowed.',
      );
    }
  }

  return page;
}

async function prepareRename(editorActions: EditorActions, call: WriteCall): Promise<Prepared> {
  const { toolArguments, toolContext, notes } = call;
  const oldTitle = argString(toolArguments, 'page', { required: true, max: 300 }).trim();
  const newTitle = argString(toolArguments, 'new_title', { required: true, max: 300 }).trim();
  const page = await checkRename(notes, { oldTitle, newTitle });

  const applyRename = async (): Promise<Applied> => {
    const current = await checkRename(notes, { oldTitle, newTitle });

    if (current.id !== page.id) {
      throw new Error('The page changed while this card was waiting. Read it again first.');
    }

    if (!current.uuid) {
      throw new Error('The page no longer has a Logseq id, so it cannot safely be renamed. Read it again first.');
    }

    const pageUuid = current.uuid.toLowerCase();
    await editorActions.renamePage(toolContext, { oldTitle: current.title, newTitle, pageUuid });
    return {
      summary: `renamed "${current.title}" to "${newTitle}"`,
      short: `renamed "${current.title}"`,
      targetUuids: [pageUuid],
    };
  };

  return {
    approval: {
      tool: TOOL_NAME,
      title: WRITE_CARD_TITLE.renamePage,
      target: `page "${page.title}"`,
      body: { kind: 'diff', before: page.title, after: newTitle },
      warnings: [
        'Page renaming uses Logseq’s editor API after approval; the bridge rechecks the page and collision before it asks the plugin to act.',
      ],
      alwaysAsk: true,
    },
    targetUuids: page.uuid ? [page.uuid.toLowerCase()] : [],
    apply: applyRename,
  };
}

export function renamePageTool(approvals: ApprovalFlow, editorActions: EditorActions): ToolDef {
  return {
    name: TOOL_NAME,
    kind: 'write',
    chatOnly: true,
    // Connected apps rename through the Connected apps channel (the card shows in the panel).
    ...(editorActions.forApps ? { apps: true } : {}),
    description:
      'Propose renaming a visible page. The user always sees the old and new title and must approve. ' +
      'The bridge refuses name collisions or any rename that would make the page or a descendant more visible.',
    inputSchema: INPUT_SCHEMA,
    label: () => 'proposing a page rename',
    run: approvals.runner(TOOL_NAME, (call) => prepareRename(editorActions, call)),
  };
}
