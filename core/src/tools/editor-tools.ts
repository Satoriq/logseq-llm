import { plainOutput } from './plain-output.ts';
import { BRIDGE_EVENT } from '../contracts/bridge-events.ts';
import type { GraphPort } from '../contracts/graph-port.ts';
import { chainOf, isPage } from '../graph/graph-entities.ts';
import type { GNode, PropertyInfo } from '../graph/graph-entities.ts';
import { visibleTo } from '../policy/privacy-policy.ts';
import type { Policy } from '../policy/privacy-policy.ts';
import { isUuid } from '../shared/guards.ts';
import { argString, ToolInputError } from './tool-contracts.ts';
import { TOOL_ERROR } from './tool-errors.ts';
import { TOOL_MESSAGE } from './tool-messages-constants.ts';
import { blockUuid, requiredInput } from './input-schema.ts';
import type { ToolContext, ToolDef } from '../contracts/tool.ts';
import { MAX_QUOTED_TEXT_CHARS } from '../shared/text-limits.ts';
import { displayText } from '../shared/text-format.ts';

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
export function editorTools(dependencies: EditorToolDeps): ToolDef[] {
  return [openPageTool(dependencies), openBlockTool(dependencies)];
}

/** A page stands alone: its namespace parents are not part of its own verdict. */
function isVisible(dependencies: EditorToolDeps, node: GNode, toolContext: ToolContext): boolean {
  const { visibility } = dependencies.policy.evaluate({ node, chain: isPage(node) ? [] : chainOf(node) });
  return visibleTo(visibility, toolContext.locality);
}

function openPageTool(dependencies: EditorToolDeps): ToolDef {
  return {
    name: 'open_page',
    kind: 'editor',
    chatOnly: true,
    description:
      'Open a visible Logseq page in the user’s Logseq window. This only changes their view; it does not read or edit the page.',
    inputSchema: requiredInput({ title: { type: 'string', description: 'Exact page title' } }),
    label: (args) => `opening page "${displayText(args.title).slice(0, MAX_QUOTED_TEXT_CHARS)}"`,
    run: async (args, toolContext) => {
      await dependencies.ensureGraph();

      if (toolContext.client || !toolContext.emit) {
        throw new ToolInputError('Opening a page needs the Logseq AI panel.');
      }

      const title = argString(args, 'title', { required: true, max: 300 });
      const page = await dependencies.reader.pageByTitle(title);

      if (!page || !regularPage(page) || !isVisible(dependencies, page, toolContext)) {
        throw new ToolInputError(`No page named "${title}".`);
      }

      toolContext.emit(BRIDGE_EVENT.editorOpenPage, { title: page.title });
      return plainOutput(`Opened page "${page.title}" in Logseq.`);
    },
  };
}

function openBlockTool(dependencies: EditorToolDeps): ToolDef {
  return {
    name: 'open_block',
    kind: 'editor',
    chatOnly: true,
    description:
      'Open a visible Logseq block in the user’s Logseq window. This only changes their view; it does not read or edit the block.',
    inputSchema: requiredInput({ uuid: blockUuid('Block uuid from a read result') }),
    label: () => 'opening a block',
    run: async (args, toolContext) => {
      await dependencies.ensureGraph();

      if (toolContext.client || !toolContext.emit) {
        throw new ToolInputError('Opening a block needs the Logseq AI panel.');
      }

      const uuid = argString(args, 'uuid', { required: true, max: 64 });
      if (!isUuid(uuid)) throw new ToolInputError(TOOL_ERROR.blockUuid);

      const block = (await dependencies.reader.byUuids([uuid]))[0];

      if (
        !block ||
        block.createdFromProperty !== null ||
        isPage(block) ||
        !isVisible(dependencies, block, toolContext)
      ) {
        throw new ToolInputError(`No block with id ${uuid}.`);
      }

      toolContext.emit(BRIDGE_EVENT.editorOpenBlock, { uuid: (block.uuid as string).toLowerCase() });
      return plainOutput(TOOL_MESSAGE.openedBlock);
    },
  };
}
