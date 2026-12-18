import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import type { GNode } from '../../../../core/src/graph/graph-entities.ts';
import { plural, displayText } from '../../../../core/src/shared/text-format.ts';

import {
  assertOnlyFields,
  hasMethods,
  hasWritePorts,
  inSteps,
  runReviewedWrite,
  VisibleNotes,
} from '../reviewed-write/index.ts';
import type { ReviewedWritePorts } from '../reviewed-write/index.ts';
import { assertSafeRename } from './rename-check.ts';
import { argString, ToolInputError } from '../tool-runner/index.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../tool-runner/index.ts';
import { PAGE_WRITE_TEXT } from './reviewed-page-write-constants.ts';
import { MAX_QUOTED_TEXT_CHARS } from '../../../../core/src/shared/text-limits.ts';
import { LINE_BREAK_CHARACTER } from '../../../../core/src/shared/text-patterns.ts';

const MAX_TITLE = 200;
const MAX_PAGE_REMOVALS = 20;

export type SdkPageEditor = {
  createPage(title: string): Promise<void>;
  deletePage(title: string): Promise<void>;
  renamePage(oldTitle: string, newTitle: string, expectedPageUuid: string): Promise<void>;
};

export type PluginEngineReviewedPageWriteOptions = ReviewedWritePorts & { editor: SdkPageEditor };

function pageTitle(value: unknown, field: string): string {
  const title = argString({ [field]: value }, field, { required: true, max: MAX_TITLE }).trim();

  if (title === '' || LINE_BREAK_CHARACTER.test(title)) {
    throw new ToolInputError(`"${field}" must be a non-empty one-line page title`);
  }

  return title;
}

function syntheticPage(title: string): GNode {
  return {
    id: -1,
    uuid: null,
    title,
    name: title.toLowerCase(),
    ident: null,
    pageId: null,
    parentId: null,
    order: '',
    journalDay: null,
    status: null,
    tags: [],
    refs: [],
    props: new Map(),
    properties: [],
    createdAt: null,
    updatedAt: null,
    createdFromProperty: null,
    parent: null,
  };
}

function uniquePageTitles(args: Record<string, unknown>): string[] {
  const { pages, ...others } = args;

  if (
    Object.keys(others).length > 0 ||
    !Array.isArray(pages) ||
    pages.length === 0 ||
    pages.length > MAX_PAGE_REMOVALS
  ) {
    throw new ToolInputError(`"pages" must contain 1 to ${MAX_PAGE_REMOVALS} page titles`);
  }

  const titles = pages.map((value) => pageTitle(value, 'pages'));
  return [...new Map(titles.map((title) => [title.toLowerCase(), title] as const)).values()];
}

class PageWrites {
  readonly #options: PluginEngineReviewedPageWriteOptions;
  readonly #notes: VisibleNotes;

  constructor(options: PluginEngineReviewedPageWriteOptions) {
    this.#options = options;
    this.#notes = new VisibleNotes(options);
  }

  async create(args: Record<string, unknown>, context: ToolContext): Promise<ToolOutput> {
    assertOnlyFields(args, ['title'], () => 'native create_page only accepts "title"');
    const title = pageTitle(args.title, 'title');
    const { reader, ensureGraph, editor } = this.#options;
    await ensureGraph();
    if (await reader.pageByTitle(title)) throw new ToolInputError(`A page named "${title}" already exists.`);

    if (!this.#notes.canSee(syntheticPage(title), context.locality)) {
      throw new ToolInputError(`A page named "${title}" cannot be created by this model.`);
    }

    return runReviewedWrite(context, this.#options.audit, {
      tool: 'create_page',
      noun: 'page creation',
      card: {
        title: PAGE_WRITE_TEXT.createTitle,
        target: 'new page',
        body: { kind: 'text', text: title },
        warnings: [],
      },
      targetUuids: [],
      apply: async () => {
        await ensureGraph();

        if (await reader.pageByTitle(title)) {
          throw new ToolInputError(`A page named "${title}" now exists. Read it again first.`);
        }

        await editor.createPage(title);
        return { detail: '1 page', text: `Applied: created page "${title}".` };
      },
    });
  }

  async rename(args: Record<string, unknown>, context: ToolContext): Promise<ToolOutput> {
    assertOnlyFields(args, ['page', 'title'], () => 'native rename_page accepts only "page" and "title"');
    const oldTitle = pageTitle(args.page, 'page');
    const newTitle = pageTitle(args.title, 'title');

    if (oldTitle.toLowerCase() === newTitle.toLowerCase()) {
      throw new ToolInputError('The page already has that title.');
    }

    const page = await this.#existingPage(oldTitle, context);
    const { uuid } = page;
    if (!uuid) throw new ToolInputError('The page cannot be safely renamed.');

    if (!this.#notes.canSee(syntheticPage(newTitle), context.locality)) {
      throw new ToolInputError(`The page cannot be renamed to "${newTitle}" by this model.`);
    }

    await assertSafeRename(this.#options, { page, newTitle, locality: context.locality });
    return runReviewedWrite(context, this.#options.audit, {
      tool: 'rename_page',
      noun: 'rename',
      card: {
        title: PAGE_WRITE_TEXT.renameTitle,
        target: `page "${page.title}"`,
        body: { kind: 'diff', before: page.title, after: newTitle },
        warnings: [],
      },
      targetUuids: [uuid],
      apply: async () => {
        const current = await this.#existingPage(oldTitle, context);

        if (current.id !== page.id || current.uuid?.toLowerCase() !== uuid.toLowerCase()) {
          throw new ToolInputError('The page changed while approval was open. Read it again first.');
        }

        await assertSafeRename(this.#options, { page: current, newTitle, locality: context.locality });
        await this.#options.editor.renamePage(page.title, newTitle, uuid);
        return { detail: '1 page', text: `Applied: renamed page "${page.title}" to "${newTitle}".` };
      },
    });
  }

  async remove(args: Record<string, unknown>, context: ToolContext): Promise<ToolOutput> {
    const pages = await Promise.all(uniquePageTitles(args).map((title) => this.#existingPage(title, context)));
    return runReviewedWrite(context, this.#options.audit, {
      tool: 'remove_pages',
      noun: 'deletion',
      card: {
        title: `Delete ${pages.length} ${plural(pages.length, 'page')}?`,
        target: pages.length === 1 ? `page "${pages[0]?.title ?? ''}"` : `${pages.length} visible pages`,
        body: { kind: 'remove', text: pages.map((page) => page.title).join('\n') },
        warnings: ['Deleting a page also deletes every block on it.'],
      },
      targetUuids: pages.flatMap((page) => (page.uuid ? [page.uuid] : [])),
      ...inSteps(pages, { noun: 'deletion', done: 'deleted', unit: 'page' }, async (page) => {
        const current = await this.#existingPage(page.title, context);

        if (current.id !== page.id || current.uuid !== page.uuid) {
          throw new ToolInputError('A page changed while approval was open. Read it again first.');
        }

        await this.#options.editor.deletePage(page.title);
      }),
    });
  }

  async #existingPage(title: string, context: ToolContext): Promise<GNode> {
    await this.#options.ensureGraph();
    const page = await this.#notes.page(title, context.locality);
    if (!page) throw new ToolInputError(`The page "${title}" is unavailable.`);

    return page;
  }
}

/** DB-native SDK page changes, always one approval card and one post-card recheck. */
export function pluginEngineReviewedPageWriteTools(options: PluginEngineReviewedPageWriteOptions): ToolDef[] {
  if (!hasWritePorts(options) || !hasMethods(options.editor, ['createPage', 'deletePage', 'renamePage'])) {
    throw new Error('plugin-engine reviewed page writes require reader, policy, graph guard, SDK editor, and audit');
  }

  const pages = new PageWrites(options);
  return [
    {
      name: 'create_page',
      kind: 'write',
      chatOnly: true,
      description: 'Propose creating a new empty page. The user sees the title and must approve it.',
      inputSchema: objectInput({ title: { type: 'string' } }, ['title']),
      label: (args) => `proposing page "${displayText(args.title).slice(0, MAX_QUOTED_TEXT_CHARS)}"`,
      run: (args, context) => pages.create(args, context),
    },
    {
      name: 'rename_page',
      kind: 'write',
      chatOnly: true,
      description: 'Propose renaming one visible page. The user must approve it.',
      inputSchema: objectInput({ page: { type: 'string' }, title: { type: 'string' } }, ['page', 'title']),
      label: () => 'proposing a page rename',
      run: (args, context) => pages.rename(args, context),
    },
    {
      name: 'remove_pages',
      kind: 'write',
      chatOnly: true,
      description: 'Propose deleting one or more visible pages, including their blocks. The user must approve it.',
      inputSchema: objectInput(
        { pages: { type: 'array', minItems: 1, maxItems: MAX_PAGE_REMOVALS, items: { type: 'string' } } },
        ['pages'],
      ),
      label: () => 'proposing page deletion',
      run: (args, context) => pages.remove(args, context),
    },
  ];
}
