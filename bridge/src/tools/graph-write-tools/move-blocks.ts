import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import { plural } from '../../../../core/src/shared/text-format.ts';
import { quoteText } from '../graph-write-text.ts';
import type { ToolDef } from '../tool-contracts/index.ts';
import type { ApprovalFlow, WriteCall } from './approval-flow.ts';
import { applyInSteps } from './batch-apply.ts';
import { WRITE_CARD_TITLE } from './graph-write-tools-constants.ts';
import { areSameMoves, planMoves, readMoves, requireIndependentMoves, type MovePlan } from './move-plan.ts';
import type { Applied, ApplyOpts, Prepared } from './types.ts';

const TOOL_NAME = 'move_blocks';

const INPUT_SCHEMA: ToolDef['inputSchema'] = objectInput(
  {
    moves: {
      type: 'array',
      minItems: 1,
      maxItems: 50,
      items: objectInput(
        {
          uuid: { type: 'string', description: 'Visible block uuid' },
          page: { type: 'string', description: 'Destination page title' },
          parent_uuid: { type: 'string', description: 'Destination block uuid' },
          position: { type: 'string', enum: ['last-child', 'first-child', 'after'] },
        },
        ['uuid'],
      ),
    },
  },
  ['moves'],
);

function describeDestination({ input, anchor, destinationPage }: MovePlan): string {
  const end = input.position === 'first-child' ? 'the top of' : 'the end of';
  if (!anchor) return `${end} page "${destinationPage.title}"`;

  const label = quoteText(anchor.title);
  return input.position === 'after' ? `after ${label} on page "${destinationPage.title}"` : `${end} ${label}`;
}

function moveDiff(plan: MovePlan): { before: string; after: string } {
  const block = quoteText(plan.node.title);
  return {
    before: `${block}\non page "${plan.sourcePage.title}"`,
    after: `${block}\n${describeDestination(plan)}`,
  };
}

function moveOptions({ node, input, anchor, destinationPage }: MovePlan): Record<string, string> {
  return {
    uuid: (node.uuid as string).toLowerCase(),
    pos: input.position === 'after' ? 'sibling' : input.position,
    ...(anchor ? { 'target-uuid': (anchor.uuid as string).toLowerCase() } : { 'target-page': destinationPage.title }),
  };
}

/** Re-runs the full policy check after a wait, then makes each exact destination move. */
async function applyMoves(
  { writer, notes }: WriteCall,
  plans: readonly MovePlan[],
  applyOptions: ApplyOpts,
): Promise<Omit<Applied, 'targetUuids'>> {
  const total = plans.length;
  const inputs = plans.map(({ input }) => input);
  const currentPlans = await planMoves(notes, inputs);

  if (!areSameMoves(plans, currentPlans)) {
    throw new Error('One or more source or destination blocks changed. Read the page again first.');
  }

  await applyInSteps(currentPlans, applyOptions, async (plan, doneCount) => {
    await writer.apply(['upsert', 'block'], moveOptions(plan), `${doneCount} of ${total} moves applied, then: `);
  });

  const summary = `moved ${total} ${plural(total, 'block')}`;
  return { summary, short: summary };
}

async function prepareMoves(call: WriteCall): Promise<Prepared> {
  const plans = await planMoves(call.notes, readMoves(call.toolArguments.moves));
  requireIndependentMoves(plans);
  const targetUuids = plans.map(({ node }) => (node.uuid as string).toLowerCase());
  const only = plans.length === 1 ? plans[0] : undefined;
  return {
    approval: {
      tool: TOOL_NAME,
      title: WRITE_CARD_TITLE.moveBlocks(plans.length),
      target: only ? `block on page "${only.sourcePage.title}"` : `${plans.length} blocks`,
      body: only ? { kind: 'diff', ...moveDiff(only) } : { kind: 'diffs', items: plans.map(moveDiff) },
      warnings: [],
      alwaysAsk: true,
    },
    targetUuids,
    apply: async (applyOptions) => ({ ...(await applyMoves(call, plans, applyOptions)), targetUuids }),
  };
}

export function moveBlocksTool(approvals: ApprovalFlow): ToolDef {
  return {
    name: TOOL_NAME,
    kind: 'write',
    description:
      'Propose moving existing visible blocks. Each move gives a block uuid and exactly one destination: page or parent_uuid. ' +
      'The bridge checks every moved descendant and refuses a destination that would loosen its privacy scope. The user always reviews the before/after card.',
    inputSchema: INPUT_SCHEMA,
    label: ({ moves }) =>
      Array.isArray(moves) && moves.length > 1 ? `proposing ${moves.length} block moves` : 'proposing a block move',
    run: approvals.runner(TOOL_NAME, prepareMoves),
  };
}
