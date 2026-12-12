import { chainOf, isPage } from '../../../../core/src/graph/graph-entities.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import type { AuditPort } from '../../../../core/src/contracts/audit.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import { mentionsTag } from '../../../../core/src/tools/graph-write-text.ts';
import { renderReferenceText } from '../../../../core/src/tools/graph-read-rendering.ts';
import { normalizeBlockText, reviewProposedText } from '../proposed-text/index.ts';
import { visibleTo } from '../privacy/index.ts';
import type { Policy } from '../privacy/index.ts';
import { argString, ToolInputError } from '../tool-runner/index.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../tool-runner/index.ts';

export const PLUGIN_ENGINE_UPDATE_BLOCK_TOOL = 'update_block';

export type SdkUpdateBlockEditor = {
  updateBlock(uuid: string, content: string): Promise<void>;
};

export type PluginEngineReviewedUpdateWriteOptions = {
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  ensureGraph: () => Promise<void>;
  editor: SdkUpdateBlockEditor;
  audit: AuditPort;
  resolveBlockRef: (reference: string, context: ToolContext) => string;
};

function aborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** Native block text edit (links, tags, several lines), always mediated by the existing card UI. */
export function pluginEngineReviewedUpdateWriteTool(options: PluginEngineReviewedUpdateWriteOptions): ToolDef {
  if (!options || !options.reader || !options.policy || typeof options.ensureGraph !== 'function' || !options.editor || typeof options.editor.updateBlock !== 'function' || !options.audit || typeof options.resolveBlockRef !== 'function') {
    throw new Error('plugin-engine reviewed update write requires reader, policy, graph guard, editor, audit, and block-reference ports');
  }

  const target = async (uuid: string, context: ToolContext): Promise<GNode> => {
    await options.ensureGraph();
    const node = (await options.reader.byUuids([uuid])).find((candidate) => candidate.uuid?.toLowerCase() === uuid.toLowerCase());
    if (!node || isPage(node) || node.createdFromProperty !== null || !visibleTo(options.policy.evaluate({ node, chain: chainOf(node) }).visibility, context.locality)) {
      throw new ToolInputError('The target block is unavailable.');
    }
    return node;
  };

  const record = async (
    context: ToolContext,
    view: Parameters<NonNullable<ToolContext['resolved']>>[0],
    outcome: 'applied' | 'rejected' | 'failed' | 'aborted',
    detail: string,
    uuid: string,
  ): Promise<void> => {
    context.resolved?.(view, outcome, detail);
    await options.audit.record({
      kind: 'write',
      chatId: context.chatId ?? 'plugin',
      ...(context.turnId === undefined ? {} : { turnId: context.turnId }),
      tool: PLUGIN_ENGINE_UPDATE_BLOCK_TOOL,
      outcome,
      targetUuids: [uuid],
      locality: context.locality,
    });
  };

  return {
    name: PLUGIN_ENGINE_UPDATE_BLOCK_TOOL,
    kind: 'write',
    chatOnly: true,
    description:
      "Propose replacing the text of one visible block from this turn's page read. The text may span lines and use [[Page]] links and #tags; a missing page or tag is created, and the card says so. No block references, macros or property lines (use update_tags_and_properties). The user sees the exact diff and must approve it.",
    inputSchema: {
      type: 'object',
      properties: {
        block_ref: { type: 'string', description: 'Opaque block reference from get_page in this same turn' },
        text: { type: 'string', description: 'The new block text; [[Page]] links and #tags allowed' },
      },
      required: ['block_ref', 'text'],
      additionalProperties: false,
    },
    label: () => 'proposing a block edit',
    run: async (args, context): Promise<ToolOutput> => {
      for (const key of Object.keys(args)) if (key !== 'block_ref' && key !== 'text') throw new ToolInputError('"' + key + '" is not supported by native update_block');
      if (!context.approve) throw new ToolInputError('Writes need the Logseq AI panel, where you approve them.');
      const reference = argString(args, 'block_ref', { required: true, max: 64 }) as string;
      const uuid = options.resolveBlockRef(reference, context);
      const after = normalizeBlockText(argString(args, 'text', { required: true, max: 10_000 }) as string);
      const beforeNode = await target(uuid, context);
      const stored = beforeNode.title;
      // Logseq stores links as [[uuid]]; the card and the tag checks use titles.
      const before = renderReferenceText(stored, beforeNode.refs, new Map());
      if (before === after) throw new ToolInputError('The block already has that text.');
      if (beforeNode.refs.some((reference) => !reference.isPage)) {
        throw new ToolInputError('This block contains block references, which native edits cannot keep yet. Ask the user to edit it.');
      }
      // A link the model saw as [hidden] can't be kept in its new text, so an
      // edit would silently remove it: such a block is left to the user.
      const referenced = await options.reader.byIds(beforeNode.refs.map((reference) => reference.id));
      const hiddenLinks = referenced.filter((node) => !visibleTo(options.policy.evaluate({ node, chain: isPage(node) ? [] : chainOf(node) }).visibility, context.locality)).length;
      if (hiddenLinks > 0) {
        throw new ToolInputError(`This block links to ${hiddenLinks} note${hiddenLinks === 1 ? '' : 's'} you can't see, and an edit would remove ${hiddenLinks === 1 ? 'that link' : 'those links'}. Ask the user to edit it.`);
      }
      // Dropping #private (or another privacy tag) from the text would remove the tag.
      for (const tag of beforeNode.tags) {
        if (options.policy.isProtectedTag(tag.title) && mentionsTag(before, tag.title) && !mentionsTag(after, tag.title)) {
          throw new ToolInputError(`The new text drops #${tag.title}, one of the user's privacy tags; only the user may remove it. Keep it in the text.`);
        }
      }
      const warnings = await reviewProposedText(after, { reader: options.reader, policy: options.policy, locality: context.locality, existingTags: beforeNode.tags.map((tag) => tag.title) });
      const { view, decision } = await context.approve({
        tool: PLUGIN_ENGINE_UPDATE_BLOCK_TOOL,
        title: 'Edit a block?',
        target: `a block on page "${chainOf(beforeNode).at(-1)?.title ?? '?'}"`,
        body: { kind: 'diff', before, after },
        warnings,
        alwaysAsk: true,
      });
      if (decision.decision !== 'apply' || aborted(decision.signal)) {
        const outcome = decision.reason === 'aborted' || aborted(decision.signal) ? 'aborted' : 'rejected';
        await record(context, view, outcome, outcome === 'aborted' ? 'nothing applied' : (decision.reason ?? 'rejected'), uuid);
        return { text: outcome === 'aborted' ? 'The user aborted this edit; nothing was changed.' : 'The user rejected this edit; nothing was changed.', sentUuids: [], hiddenCount: 0 };
      }
      try {
        const current = await target(uuid, context);
        if (current.title !== stored) throw new ToolInputError('The target block changed while approval was open. Read it again first.');
        if (aborted(decision.signal)) {
          await record(context, view, 'aborted', 'nothing applied', uuid);
          return { text: 'The user aborted this edit; nothing was changed.', sentUuids: [], hiddenCount: 0 };
        }
        await options.editor.updateBlock(uuid, after);
        await record(context, view, 'applied', '1 block', uuid);
        return { text: 'Applied: updated 1 block.', sentUuids: [], hiddenCount: 0 };
      } catch (error) {
        const detail = error instanceof Error ? error.message : 'Logseq refused the edit';
        await record(context, view, 'failed', detail.slice(0, 500), uuid);
        return { text: 'Logseq refused the edit: ' + detail, sentUuids: [], hiddenCount: 0 };
      }
    },
  };
}
