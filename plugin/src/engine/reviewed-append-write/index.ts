import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import { chainOf, isPage } from '../../../../core/src/graph/graph-entities.ts';
import type { GNode } from '../../../../core/src/graph/graph-entities.ts';
import { isNoLessRestrictive } from '../../../../core/src/policy/privacy-policy.ts';
import { plural } from '../../../../core/src/shared/text-format.ts';

import { reviewProposedText } from '../proposed-text/index.ts';
import {
  assertOnlyFields,
  declinedText,
  hasWritePorts,
  requireApproval,
  runReviewedWrite,
  VisibleNotes,
  WriteStopped,
} from '../reviewed-write/index.ts';
import type { ApprovedChange, ReviewedWritePorts, WriteReport } from '../reviewed-write/index.ts';
import { PluginEngineSdkInsertWriter } from '../sdk-insert-writer/index.ts';
import type { PluginEngineSdkAppendPlan, SdkInsertPlacement } from '../sdk-insert-writer/index.ts';
import { argString, ToolInputError } from '../tool-runner/index.ts';
import type { ToolContext, ToolDef, ToolOutput } from '../tool-runner/index.ts';
import { APPEND_WRITE_TEXT } from './reviewed-append-write-constants.ts';
import { MAX_PAGE_TITLE_CHARS } from '../../../../core/src/shared/text-limits.ts';
import { compareByOrder } from '../../../../core/src/graph/block-order.ts';

export { PluginEngineAppendHandleStore } from './append-handles.ts';

const BULLET_PREFIX = /^ *- /u;

export const PLUGIN_ENGINE_APPEND_BLOCKS_TOOL = 'append_blocks';

const MAX_MARKDOWN_CHARS = 50_000;
const MAX_POSITION_CHARS = 20;
const MAX_REFERENCE_CHARS = 64;

export type AppendPosition = 'last-child' | 'first-child' | 'before' | 'after';

const POSITIONS: readonly AppendPosition[] = ['last-child', 'first-child', 'before', 'after'];

const POSITION_LABEL: Readonly<Record<AppendPosition, string>> = {
  'last-child': 'at the end of',
  'first-child': 'first under',
  before: 'before',
  after: 'after',
};

export type PluginEngineReviewedAppendWriteOptions = ReviewedWritePorts & {
  writer: PluginEngineSdkInsertWriter;
  resolveParentRef?: (reference: string, context: ToolContext) => string;
};

type AppendRequest = { target: GNode; position: AppendPosition; markdown: string };

function appendPosition(args: Record<string, unknown>): AppendPosition {
  const position = (argString(args, 'position', { required: false, max: MAX_POSITION_CHARS }) ??
    'last-child') as AppendPosition;

  if (!POSITIONS.includes(position)) {
    throw new ToolInputError('"position" must be last-child, first-child, before or after');
  }

  if (args.page !== undefined && isBeside(position)) {
    throw new ToolInputError('"before" and "after" need a block reference, not a page.');
  }

  return position;
}

function isBeside(position: AppendPosition): boolean {
  return position === 'before' || position === 'after';
}

function placeLabel({ target, position }: AppendRequest): string {
  return isPage(target)
    ? `page "${target.title}", ${position === 'first-child' ? 'at the top' : 'at the end'}`
    : `${POSITION_LABEL[position]} the selected block on page "${chainOf(target).at(-1)?.title ?? '?'}"`;
}

/** Outline text without its bullets: one review covers every block, so links and tags are looked up once. */
function outlineText(markdown: string): string {
  return markdown
    .split('\n')
    .map((line) => line.replace(BULLET_PREFIX, ''))
    .join('\n');
}

class AppendBlocks {
  readonly #options: PluginEngineReviewedAppendWriteOptions;
  readonly #notes: VisibleNotes;
  readonly parentField: 'parent_ref' | 'parent_uuid';

  constructor(options: PluginEngineReviewedAppendWriteOptions) {
    this.#options = options;
    this.#notes = new VisibleNotes(options);
    this.parentField = options.resolveParentRef ? 'parent_ref' : 'parent_uuid';
  }

  async run(args: Record<string, unknown>, context: ToolContext): Promise<ToolOutput> {
    assertOnlyFields(
      args,
      [this.parentField, 'page', 'markdown', 'position'],
      (field) => `"${field}" is not supported by native append_blocks`,
    );
    requireApproval(context);
    const request = await this.#request(args, context);
    const { target, position } = request;
    const plan = this.#options.writer.plan(target.uuid as string, request.markdown);
    const warnings = await reviewProposedText(outlineText(plan.markdown), {
      reader: this.#options.reader,
      policy: this.#options.policy,
      locality: context.locality,
    });
    // A target that cannot be located fails now, not after the user approved.
    await this.#placement(target, position);
    return runReviewedWrite(context, this.#options.audit, {
      tool: PLUGIN_ENGINE_APPEND_BLOCKS_TOOL,
      noun: 'change',
      declinedAdvice: APPEND_WRITE_TEXT.declinedAdvice,
      card: {
        title: `Add ${plan.blocks} ${plural(plan.blocks, 'block')}?`,
        target: placeLabel(request),
        body: { kind: 'blocks', text: plan.markdown },
        warnings: [...warnings, ...this.#privacyWarnings(request)],
      },
      targetUuids: target.uuid ? [target.uuid] : [],
      apply: async (change) => this.#apply({ target, position, plan }, change, context),
    });
  }

  async #request(args: Record<string, unknown>, context: ToolContext): Promise<AppendRequest> {
    if ((args[this.parentField] === undefined) === (args.page === undefined)) {
      throw new ToolInputError(`Give exactly one of "${this.parentField}" or "page".`);
    }

    const markdown = argString(args, 'markdown', { required: true, max: MAX_MARKDOWN_CHARS });
    const position = appendPosition(args);

    if (args.page !== undefined) {
      const title = argString(args, 'page', { required: true, max: MAX_PAGE_TITLE_CHARS });
      return { target: await this.#visiblePage(title, context), position, markdown };
    }

    const reference = argString(args, this.parentField, { required: true, max: MAX_REFERENCE_CHARS });
    const uuid = this.#options.resolveParentRef?.(reference, context) ?? reference;
    return { target: await this.#visibleNode(uuid, context), position, markdown };
  }

  async #visibleNode(uuid: string, context: ToolContext): Promise<GNode> {
    await this.#options.ensureGraph();
    const node = await this.#notes.node(uuid, context.locality);
    if (!node) throw new ToolInputError('The target page or block is unavailable.');

    return node;
  }

  async #visiblePage(title: string, context: ToolContext): Promise<GNode> {
    await this.#options.ensureGraph();
    const page = await this.#notes.page(title, context.locality);
    if (!page?.uuid) throw new ToolInputError(`The page "${title}" is unavailable.`);

    return page;
  }

  /** Beside a block is not inside it: its privacy tags don't cover the new blocks. */
  #privacyWarnings({ target, position }: AppendRequest): string[] {
    const chain = isPage(target) || !isBeside(position) ? [] : chainOf(target);
    const [parent, ...ancestors] = chain;
    if (!parent) return [];

    const { policy } = this.#options;
    const targetVisibility = policy.evaluate({ node: target, chain }).visibility;
    const parentVisibility = policy.evaluate({ node: parent, chain: ancestors }).visibility;
    return isNoLessRestrictive(parentVisibility, targetVisibility)
      ? []
      : ['These blocks go beside, not inside, a block only local models can read, so they will not be private.'];
  }

  /** Siblings and children include hidden blocks: positions must be real, though only UUIDs are used. */
  async #placement(target: GNode, position: AppendPosition): Promise<SdkInsertPlacement> {
    if (!target.uuid) throw new ToolInputError(APPEND_WRITE_TEXT.cannotLocate);
    if (position === 'before') return { anchor: target.uuid, options: { sibling: true, before: true } };
    if (position === 'after') return { anchor: target.uuid, options: { sibling: true } };
    if (position === 'first-child') return { anchor: target.uuid, options: { sibling: false } };

    const pageId = isPage(target) ? target.id : target.pageId;
    if (pageId === null) throw new ToolInputError(APPEND_WRITE_TEXT.cannotLocate);

    const last = (await this.#options.reader.pageBlocks(pageId))
      .filter((block) => block.parentId === target.id && block.createdFromProperty === null)
      .sort(compareByOrder)
      .at(-1);
    return last?.uuid
      ? { anchor: last.uuid, options: { sibling: true } }
      : { anchor: target.uuid, options: { sibling: false } };
  }

  async #apply(
    { target, position, plan }: { target: GNode; position: AppendPosition; plan: PluginEngineSdkAppendPlan },
    change: ApprovedChange,
    context: ToolContext,
  ): Promise<WriteReport & { createdUuids: string[] }> {
    try {
      // The parent may have moved or gained a restrictive ancestor while the
      // card was open, so the just-approved target is checked again.
      const current = isPage(target)
        ? await this.#visiblePage(target.title, context)
        : await this.#visibleNode(plan.targetUuid, context);

      if (current.id !== target.id || current.uuid !== target.uuid) {
        throw new ToolInputError('The target changed while approval was open. Read it again first.');
      }

      // Siblings may have changed while the card was open: place against the live outline.
      const placement = await this.#placement(current, position);
      const created = await this.#options.writer.insert(plan, placement, change.signal);
      return {
        detail: `${created.length} blocks`,
        text: `Applied: added ${created.length} ${plural(created.length, 'block')}.`,
        createdUuids: [...created],
      };
    } catch (error) {
      if (!change.isStopped() && !(error instanceof Error && error.name === 'AbortError')) throw error;

      throw new WriteStopped(declinedText({ noun: 'change', declinedAdvice: APPEND_WRITE_TEXT.declinedAdvice }, true));
    }
  }
}

/**
 * Adds new blocks beside or under a visible block, or at the top or end of a
 * visible page, after the user approves the exact outline. Every position is
 * built from the three insert calls verified exact on Logseq DB 2.0.2:
 * "last child" and "end of page" go after the current last child, because
 * Logseq's own child insert puts blocks first.
 */
export function pluginEngineReviewedAppendWriteTool(options: PluginEngineReviewedAppendWriteOptions): ToolDef {
  if (!hasWritePorts(options) || !(options.writer instanceof PluginEngineSdkInsertWriter)) {
    throw new Error('plugin-engine reviewed append write requires reader, policy, graph guard, SDK writer, and audit');
  }

  const append = new AppendBlocks(options);
  return {
    name: PLUGIN_ENGINE_APPEND_BLOCKS_TOOL,
    kind: 'write',
    chatOnly: true,
    description:
      'Propose adding blocks next to or under one block from this turn\'s page read, or at the top or end of an existing visible page. "position": last-child (default: after the block\'s existing children, or at the end of the page), first-child (first under the block, or the top of the page), before or after (beside the block; blocks only). Text may use [[Page]] links and #tags; a missing page or tag is created, and the card says so. No block references, macros or property lines. The user always sees the exact outline and must approve it.',
    inputSchema: objectInput(
      {
        [append.parentField]: {
          type: 'string',
          description: 'Opaque append reference from get_page in this same turn',
        },
        page: { type: 'string', description: 'Existing visible page title; use instead of the block reference' },
        markdown: { type: 'string', description: 'Outline, e.g. "- Summary [[Project]]\\n  - point one #idea"' },
        position: { type: 'string', enum: [...POSITIONS], description: 'Where the blocks go; default last-child' },
      },
      ['markdown'],
    ),
    label: () => 'proposing new blocks',
    run: (args, context) => append.run(args, context),
  };
}
