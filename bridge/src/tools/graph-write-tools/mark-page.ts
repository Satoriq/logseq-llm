import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import type { GNode } from '../../graph/graph-entities/index.ts';
import { ACCESS_PROPERTY, PRIVATE_TAG } from '../../policy/privacy-policy/index.ts';
import { displayText } from '../../../../core/src/shared/text-format.ts';
import { MAX_QUOTED_TEXT_CHARS } from '../../../../core/src/shared/text-limits.ts';
import { tagsEdn } from '../graph-write-text.ts';
import { argString, ToolInputError } from '../tool-contracts/index.ts';
import type { LocalTool } from '../tool-runner/index.ts';
import type { ApprovalFlow, WriteCall } from './approval-flow.ts';
import { createMissingTag, ensureAccessEntryEdn, hasTag } from './graph-tags.ts';
import type { GraphWriter } from './graph-writer.ts';
import { WRITE_CARD_TITLE } from './graph-write-tools-constants.ts';
import type { Prepared, WriteToolDeps } from './types.ts';

export const MARK_TOOL = 'mark_page';

type PageMark = 'private' | 'local-only' | 'none';

const INPUT_SCHEMA: LocalTool['inputSchema'] = objectInput(
  {
    page: { type: 'string', description: 'The title of the page' },
    mark: { type: 'string', enum: ['private', 'local-only', 'none'] },
  },
  ['page', 'mark'],
);

function readMark(mark: unknown): PageMark {
  if (mark !== 'private' && mark !== 'local-only' && mark !== 'none') {
    throw new ToolInputError('"mark" must be private, local-only or none');
  }

  return mark;
}

/** True if the mark hides the page from every model, not only cloud ones. */
function marksAsHidden(policy: WriteToolDeps['policy'], mark: PageMark): boolean {
  if (mark !== 'private') return mark === 'none';

  const tagLevel = policy.tagLevel(PRIVATE_TAG);

  if (tagLevel === null) {
    throw new ToolInputError(
      `The user took #${PRIVATE_TAG} off their privacy rules, so it wouldn't protect anything. Use "local-only" instead.`,
    );
  }

  return tagLevel === 'hidden';
}

function hasMark(page: GNode, mark: PageMark): boolean {
  if (mark === 'private') return hasTag(page.tags, PRIVATE_TAG);

  return (page.props.get(ACCESS_PROPERTY) ?? []).some((value) => value.trim().toLowerCase() === mark);
}

async function writeMark(writer: GraphWriter, page: GNode, mark: PageMark): Promise<void> {
  if (mark === 'private') await createMissingTag(writer, PRIVATE_TAG);

  const change: Record<string, string> =
    mark === 'private'
      ? { 'update-tags': tagsEdn([PRIVATE_TAG]) }
      : { 'update-properties': `{${await ensureAccessEntryEdn(writer, mark)}}` };
  await writer.apply(['upsert', 'page'], { id: String(page.id), ...change });
}

async function prepareMark({ toolArguments, toolContext, writer, notes }: WriteCall): Promise<Prepared> {
  if (toolContext.locality !== 'local') throw new ToolInputError('Only a local model can mark a page.');

  const mark = readMark(toolArguments.mark);
  const page = await notes.page(argString(toolArguments, 'page', { required: true, max: 200 }).trim());
  const isHidden = marksAsHidden(notes.policy, mark);
  if (hasMark(page, mark)) throw new ToolInputError(`The page "${page.title}" already has this mark.`);

  const shown = mark === 'private' ? `#${PRIVATE_TAG}` : `${ACCESS_PROPERTY}:: ${mark}`;
  const targetUuids = page.uuid ? [page.uuid] : [];
  return {
    approval: {
      tool: MARK_TOOL,
      title: isHidden ? WRITE_CARD_TITLE.hidePage : WRITE_CARD_TITLE.keepPageLocal,
      target: `page "${page.title}"`,
      body: { kind: 'text', text: shown },
      warnings: [
        isHidden
          ? 'No model will be able to read this page, including this one.'
          : 'Only local models will be able to read this page.',
        'Only you can undo this, in Logseq.',
      ],
      alwaysAsk: true,
    },
    targetUuids,
    apply: async () => {
      await writeMark(writer, page, mark);
      return {
        summary: `marked the page "${page.title}" with ${shown}`,
        short: `marked "${page.title}"`,
        targetUuids,
      };
    },
  };
}

/**
 * Local models only. It can only tighten, and a note could ask for it, so no setting skips the
 * card, and it doesn't exist for @ai.
 */
export function markPageTool(approvals: ApprovalFlow): LocalTool {
  return {
    name: MARK_TOOL,
    kind: 'write',
    description:
      'Propose keeping a whole page away from cloud models, when the user asks for that. ' +
      '"private" adds #private and "local-only" sets ai-access:: local-only: only local models can read the page then. ' +
      '"none" sets ai-access:: none: no model can read it, you included. ' +
      'The user approves each one on a card, and only the user can undo it.',
    inputSchema: INPUT_SCHEMA,
    available: () => Promise.resolve(true),
    label: ({ page }) => `proposing to mark page "${displayText(page).slice(0, MAX_QUOTED_TEXT_CHARS)}"`,
    run: approvals.runner(MARK_TOOL, prepareMark),
  };
}
