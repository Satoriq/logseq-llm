import type { GraphPort } from '../contracts/graph-port.ts';
import { chainOf, isPage } from '../graph/graph-entities.ts';
import type { GNode, PropertyInfo } from '../graph/graph-entities.ts';
import { isUuid } from '../graph/graph-query.ts';
import { visibleTo } from '../policy/privacy-policy.ts';
import type { Policy } from '../policy/privacy-policy.ts';
import { argString, ToolInputError } from './tool-contracts.ts';
import type { ToolDef } from '../contracts/tool.ts';

/** Dependencies a host must inject before navigation tools can inspect graph identity. */
export type EditorToolDeps = {
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  ensureGraph: () => Promise<void>;
};

function regularPage(node: Parameters<typeof isPage>[0]): boolean {
  return isPage(node) && node.name !== null && node.ident === null;
}

/**
 * UI-only navigation requests. The host still has to supply an event port; no
 * graph mutation or host global is available to these definitions.
 */
export function editorTools(deps: EditorToolDeps): ToolDef[] {
  return [
    {
      name: 'open_page',
      kind: 'editor',
      chatOnly: true,
      description: 'Open a visible Logseq page in the user’s Logseq window. This only changes their view; it does not read or edit the page.',
      inputSchema: {
        type: 'object',
        properties: { title: { type: 'string', description: 'Exact page title' } },
        required: ['title'],
        additionalProperties: false,
      },
      label: (args) => `opening page "${String(args.title ?? '').slice(0, 40)}"`,
      run: async (args, ctx) => {
        await deps.ensureGraph();
        if (ctx.client || !ctx.emit) throw new ToolInputError('Opening a page needs the Logseq AI panel.');
        const title = argString(args, 'title', { required: true, max: 300 }) as string;
        const page = await deps.reader.pageByTitle(title);
        if (!page || !regularPage(page) || !visibleTo(deps.policy.evaluate({ node: page, chain: [] }).visibility, ctx.locality)) {
          throw new ToolInputError(`No page named "${title}".`);
        }
        ctx.emit('editor.open_page', { title: page.title });
        return { text: `Opened page "${page.title}" in Logseq.`, sentUuids: [], hiddenCount: 0 };
      },
    },
    {
      name: 'open_block',
      kind: 'editor',
      chatOnly: true,
      description: 'Open a visible Logseq block in the user’s Logseq window. This only changes their view; it does not read or edit the block.',
      inputSchema: {
        type: 'object',
        properties: { uuid: { type: 'string', description: 'Block uuid from a read result' } },
        required: ['uuid'],
        additionalProperties: false,
      },
      label: () => 'opening a block',
      run: async (args, ctx) => {
        await deps.ensureGraph();
        if (ctx.client || !ctx.emit) throw new ToolInputError('Opening a block needs the Logseq AI panel.');
        const uuid = argString(args, 'uuid', { required: true, max: 64 }) as string;
        if (!isUuid(uuid)) throw new ToolInputError('"uuid" must be a block uuid');
        const block = (await deps.reader.byUuids([uuid]))[0];
        if (!block || block.createdFromProperty !== null || isPage(block) || !visibleTo(deps.policy.evaluate({ node: block, chain: chainOf(block) }).visibility, ctx.locality)) {
          throw new ToolInputError(`No block with id ${uuid}.`);
        }
        ctx.emit('editor.open_block', { uuid: (block.uuid as string).toLowerCase() });
        return { text: 'Opened the block in Logseq.', sentUuids: [], hiddenCount: 0 };
      },
    },
  ];
}
