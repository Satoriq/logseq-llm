import { chainOf, isPage } from '../../../../core/src/graph/graph-entities.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { AuditPort } from '../../../../core/src/contracts/audit.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import { visibleTo } from '../privacy/index.ts';
import { isNoLessRestrictive } from '../../../../core/src/policy/privacy-policy.ts';
import type { Policy } from '../privacy/index.ts';
import { argString, ToolInputError } from '../tool-runner/index.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../tool-runner/index.ts';

const MAX_TITLE = 200;
const MAX_PAGE_REMOVALS = 20;

export type SdkPageEditor = {
  createPage(title: string): Promise<void>;
  deletePage(title: string): Promise<void>;
  renamePage(oldTitle: string, newTitle: string, expectedPageUuid: string): Promise<void>;
};

export type PluginEngineReviewedPageWriteOptions = {
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  ensureGraph: () => Promise<void>;
  editor: SdkPageEditor;
  audit: AuditPort;
};

function pageTitle(value: unknown, field: string): string {
  const title = (argString({ [field]: value }, field, { required: true, max: MAX_TITLE }) as string).trim();
  if (title === '' || /[\r\n]/u.test(title)) throw new ToolInputError(`"${field}" must be a non-empty one-line page title`);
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

function aborted(context: ToolContext, signal?: AbortSignal): boolean {
  return context.signal?.aborted === true || signal?.aborted === true;
}

/** DB-native SDK page changes, always one approval card and one post-card recheck. */
export function pluginEngineReviewedPageWriteTools(options: PluginEngineReviewedPageWriteOptions): ToolDef[] {
  if (!options?.reader || !options.policy || typeof options.ensureGraph !== 'function' || !options.editor || typeof options.editor.createPage !== 'function' || typeof options.editor.deletePage !== 'function' || typeof options.editor.renamePage !== 'function' || !options.audit) {
    throw new Error('plugin-engine reviewed page writes require reader, policy, graph guard, SDK editor, and audit');
  }

  const existingPage = async (title: string, context: ToolContext): Promise<GNode> => {
    await options.ensureGraph();
    const page = await options.reader.pageByTitle(title);
    if (!page || !isPage(page) || !visibleTo(options.policy.evaluate({ node: page, chain: [] }).visibility, context.locality)) {
      throw new ToolInputError(`The page "${title}" is unavailable.`);
    }
    return page;
  };
  /**
   * A new title can change privacy: a page rule may stop matching it, and a
   * tag page is matched by its title wherever the tag is used. As in the
   * Bridge, every block of the page must be visible and none may become more
   * visible; a privacy tag (or a name that would become one) is user-only.
   */
  const inspectRename = async (page: GNode, newTitle: string, context: ToolContext): Promise<void> => {
    const collision = await options.reader.pageByTitle(newTitle);
    if (collision && collision.id !== page.id) throw new ToolInputError(`A page or tag named "${newTitle}" already exists.`);
    if (page.ident?.includes('class/') && (options.policy.tagWrite(page.title) !== 'normal' || options.policy.tagWrite(newTitle) !== 'normal')) {
      throw new ToolInputError('A privacy tag can only be added to notes; only the user may rename it.');
    }
    const renamed: GNode = { ...page, title: newTitle, name: newTitle.toLowerCase() };
    const entries = [{ node: page, chain: [] as GNode[] }, ...(await options.reader.pageBlocksWithChains(page.id)).map((node) => ({ node, chain: chainOf(node) }))];
    for (const entry of entries) {
      const current = options.policy.evaluate(entry).visibility;
      if (!visibleTo(current, context.locality)) throw new ToolInputError('This page contains a block this AI cannot see, so it cannot safely rename the page.');
      const proposed = options.policy.evaluate({
        node: entry.node.id === page.id ? renamed : entry.node,
        chain: entry.chain.map((node) => (node.id === page.id ? renamed : node)),
      }).visibility;
      if (!isNoLessRestrictive(proposed, current)) throw new ToolInputError('This name would make the page or one of its blocks more visible, so only the user may rename it.');
    }
  };
  const record = async (context: ToolContext, tool: string, view: Parameters<NonNullable<ToolContext['resolved']>>[0], outcome: 'applied' | 'rejected' | 'failed' | 'aborted', detail: string, targetUuids: string[]): Promise<void> => {
    context.resolved?.(view, outcome, detail);
    await options.audit.record({
      kind: 'write',
      chatId: context.chatId ?? 'plugin',
      ...(context.turnId === undefined ? {} : { turnId: context.turnId }),
      tool,
      outcome,
      targetUuids,
      locality: context.locality,
    });
  };
  const requireApproval = (context: ToolContext): NonNullable<ToolContext['approve']> => {
    if (!context.approve) throw new ToolInputError('Writes need the Logseq AI panel, where you approve them.');
    return context.approve;
  };

  const createPage: ToolDef = {
    name: 'create_page',
    kind: 'write',
    chatOnly: true,
    description: 'Propose creating a new empty page. The user sees the title and must approve it.',
    inputSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false },
    label: (args) => `proposing page "${String(args.title ?? '').slice(0, 40)}"`,
    run: async (args, context): Promise<ToolOutput> => {
      if (Object.keys(args).some((key) => key !== 'title')) throw new ToolInputError('native create_page only accepts "title"');
      const title = pageTitle(args.title, 'title');
      await options.ensureGraph();
      if (await options.reader.pageByTitle(title)) throw new ToolInputError(`A page named "${title}" already exists.`);
      if (!visibleTo(options.policy.evaluate({ node: syntheticPage(title), chain: [] }).visibility, context.locality)) throw new ToolInputError(`A page named "${title}" cannot be created by this model.`);
      const { view, decision } = await requireApproval(context)({ tool: 'create_page', title: 'Create a page?', target: 'new page', body: { kind: 'text', text: title }, warnings: [], alwaysAsk: true });
      if (decision.decision !== 'apply' || aborted(context, decision.signal)) {
        const outcome = decision.reason === 'aborted' || aborted(context, decision.signal) ? 'aborted' : 'rejected';
        await record(context, 'create_page', view, outcome, 'nothing applied', []);
        return { text: `The user ${outcome === 'aborted' ? 'aborted' : 'rejected'} this page creation; nothing was changed.`, sentUuids: [], hiddenCount: 0 };
      }
      try {
        await options.ensureGraph();
        if (await options.reader.pageByTitle(title)) throw new ToolInputError(`A page named "${title}" now exists. Read it again first.`);
        await options.editor.createPage(title);
        await record(context, 'create_page', view, 'applied', '1 page', []);
        return { text: `Applied: created page "${title}".`, sentUuids: [], hiddenCount: 0 };
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'Logseq refused the page creation';
        await record(context, 'create_page', view, 'failed', detail.slice(0, 500), []);
        return { text: `Logseq refused the page creation: ${detail}`, sentUuids: [], hiddenCount: 0 };
      }
    },
  };

  const renamePage: ToolDef = {
    name: 'rename_page',
    kind: 'write',
    chatOnly: true,
    description: 'Propose renaming one visible page. The user must approve it.',
    inputSchema: { type: 'object', properties: { page: { type: 'string' }, title: { type: 'string' } }, required: ['page', 'title'], additionalProperties: false },
    label: () => 'proposing a page rename',
    run: async (args, context): Promise<ToolOutput> => {
      if (Object.keys(args).some((key) => key !== 'page' && key !== 'title')) throw new ToolInputError('native rename_page accepts only "page" and "title"');
      const oldTitle = pageTitle(args.page, 'page');
      const newTitle = pageTitle(args.title, 'title');
      if (oldTitle.toLowerCase() === newTitle.toLowerCase()) throw new ToolInputError('The page already has that title.');
      const page = await existingPage(oldTitle, context);
      if (!page.uuid) throw new ToolInputError('The page cannot be safely renamed.');
      if (!visibleTo(options.policy.evaluate({ node: syntheticPage(newTitle), chain: [] }).visibility, context.locality)) throw new ToolInputError(`The page cannot be renamed to "${newTitle}" by this model.`);
      await inspectRename(page, newTitle, context);
      const { view, decision } = await requireApproval(context)({ tool: 'rename_page', title: 'Rename a page?', target: `page "${page.title}"`, body: { kind: 'diff', before: page.title, after: newTitle }, warnings: [], alwaysAsk: true });
      const targets = [page.uuid];
      if (decision.decision !== 'apply' || aborted(context, decision.signal)) {
        const outcome = decision.reason === 'aborted' || aborted(context, decision.signal) ? 'aborted' : 'rejected';
        await record(context, 'rename_page', view, outcome, 'nothing applied', targets);
        return { text: `The user ${outcome === 'aborted' ? 'aborted' : 'rejected'} this rename; nothing was changed.`, sentUuids: [], hiddenCount: 0 };
      }
      try {
        const current = await existingPage(oldTitle, context);
        if (current.id !== page.id || current.uuid?.toLowerCase() !== page.uuid.toLowerCase()) throw new ToolInputError('The page changed while approval was open. Read it again first.');
        await inspectRename(current, newTitle, context);
        await options.editor.renamePage(page.title, newTitle, page.uuid);
        await record(context, 'rename_page', view, 'applied', '1 page', targets);
        return { text: `Applied: renamed page "${page.title}" to "${newTitle}".`, sentUuids: [], hiddenCount: 0 };
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'Logseq refused the rename';
        await record(context, 'rename_page', view, 'failed', detail.slice(0, 500), targets);
        return { text: `Logseq refused the rename: ${detail}`, sentUuids: [], hiddenCount: 0 };
      }
    },
  };

  const removePages: ToolDef = {
    name: 'remove_pages',
    kind: 'write',
    chatOnly: true,
    description: 'Propose deleting one or more visible pages, including their blocks. The user must approve it.',
    inputSchema: { type: 'object', properties: { pages: { type: 'array', minItems: 1, maxItems: MAX_PAGE_REMOVALS, items: { type: 'string' } } }, required: ['pages'], additionalProperties: false },
    label: () => 'proposing page deletion',
    run: async (args, context): Promise<ToolOutput> => {
      if (Object.keys(args).some((key) => key !== 'pages') || !Array.isArray(args.pages) || args.pages.length === 0 || args.pages.length > MAX_PAGE_REMOVALS) throw new ToolInputError(`"pages" must contain 1 to ${MAX_PAGE_REMOVALS} page titles`);
      const titles = [...new Map(args.pages.map((value) => {
        const title = pageTitle(value, 'pages');
        return [title.toLowerCase(), title] as const;
      })).values()];
      const pages = await Promise.all(titles.map((title) => existingPage(title, context)));
      const targets = pages.flatMap((page) => (page.uuid ? [page.uuid] : []));
      const { view, decision } = await requireApproval(context)({
        tool: 'remove_pages',
        title: `Delete ${pages.length} page${pages.length === 1 ? '' : 's'}?`,
        target: pages.length === 1 ? `page "${pages[0]?.title ?? ''}"` : `${pages.length} visible pages`,
        body: { kind: 'remove', text: pages.map((page) => page.title).join('\n') },
        warnings: ['Deleting a page also deletes every block on it.'],
        alwaysAsk: true,
      });
      if (decision.decision !== 'apply' || aborted(context, decision.signal)) {
        const outcome = decision.reason === 'aborted' || aborted(context, decision.signal) ? 'aborted' : 'rejected';
        await record(context, 'remove_pages', view, outcome, 'nothing applied', targets);
        return { text: `The user ${outcome === 'aborted' ? 'aborted' : 'rejected'} this deletion; nothing was changed.`, sentUuids: [], hiddenCount: 0 };
      }
      let completed = 0;
      try {
        for (const page of pages) {
          if (aborted(context, decision.signal)) {
            await record(context, 'remove_pages', view, 'aborted', `${completed} of ${pages.length} pages`, targets);
            return { text: `The user aborted this deletion after ${completed} page${completed === 1 ? '' : 's'}; the rest were not changed.`, sentUuids: [], hiddenCount: 0 };
          }
          const current = await existingPage(page.title, context);
          if (current.id !== page.id || current.uuid !== page.uuid) throw new ToolInputError('A page changed while approval was open. Read it again first.');
          await options.editor.deletePage(page.title);
          completed += 1;
          context.progress?.(view, completed, pages.length);
        }
        await record(context, 'remove_pages', view, 'applied', `${completed} pages`, targets);
        return { text: `Applied: deleted ${completed} page${completed === 1 ? '' : 's'}.`, sentUuids: [], hiddenCount: 0 };
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'Logseq refused the deletion';
        await record(context, 'remove_pages', view, 'failed', detail.slice(0, 500), targets);
        return { text: `Logseq refused the deletion after ${completed} page${completed === 1 ? '' : 's'}: ${detail}`, sentUuids: [], hiddenCount: 0 };
      }
    },
  };

  return [createPage, renamePage, removePages];
}
