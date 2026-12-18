import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import { tagsEdn } from '../graph-write-text.ts';
import { resultIds } from '../cli-result-utils.ts';
import { argString, ToolInputError } from '../tool-contracts/index.ts';
import type { ToolDef } from '../tool-contracts/index.ts';
import type { ApprovalFlow, WriteCall } from './approval-flow.ts';
import { LINE_BREAK_WITH_PADDING, WRITE_CARD_TITLE } from './graph-write-tools-constants.ts';
import { readDestination, resolveInsertPlace } from './insert-place.ts';
import type { Prepared } from './types.ts';
import { refuseLooseningTags, textWarnings } from './written-content.ts';

const TOOL_NAME = 'create_task';
const STATUS_NAME = /^[a-z-]+$/;

const INPUT_SCHEMA: ToolDef['inputSchema'] = objectInput(
  {
    content: { type: 'string' },
    page: { type: 'string', description: 'Title of an existing page' },
    parent_uuid: { type: 'string', description: 'Block uuid to put the task under' },
    status: { type: 'string', description: 'todo (default), doing, done, ...' },
  },
  ['content'],
);

async function prepareTask(call: WriteCall): Promise<Prepared> {
  const { toolArguments, writer, notes } = call;
  const content = argString(toolArguments, 'content', { required: true, max: 5000 })
    .replace(LINE_BREAK_WITH_PADDING, ' ')
    .trim();
  const status = (argString(toolArguments, 'status', { required: false, max: 30 }) ?? 'todo').toLowerCase();
  if (!STATUS_NAME.test(status)) throw new ToolInputError('"status" must be a word like todo');

  const destination = readDestination(toolArguments, 'give');
  refuseLooseningTags(notes.policy, content);
  const warnings = await textWarnings(notes, content);
  const place = await resolveInsertPlace(call, { ...destination, position: 'last-child' });

  return {
    approval: {
      tool: TOOL_NAME,
      title: WRITE_CARD_TITLE.addTask,
      target: place.target,
      body: { kind: 'text', text: `[${status}] ${content}` },
      warnings,
    },
    targetUuids: place.targetUuids,
    apply: async () => {
      const ids = resultIds((await writer.apply(['upsert', 'task'], { content, status, ...place.options })).json);

      // `upsert task` has no --update-tags, so tag the new task in a second, equally approved step.
      if (place.aiTagTitle)
        for (const id of ids) {
          await writer.apply(
            ['upsert', 'block'],
            { id: String(id), 'update-tags': tagsEdn([place.aiTagTitle]) },
            'task created, but tagging it failed: ',
          );
        }

      const uuids = await writer.uuidsOf(ids);
      return {
        summary: `created task${uuids.length ? ` [id:${uuids[0]}]` : ''}`,
        short: 'created a task',
        targetUuids: [...place.targetUuids, ...uuids],
        created: uuids,
      };
    },
  };
}

export function createTaskTool(approvals: ApprovalFlow): ToolDef {
  return {
    name: TOOL_NAME,
    kind: 'write',
    description: 'Propose a new task (#Task) on a page or under a block. The user must approve it.',
    inputSchema: INPUT_SCHEMA,
    label: () => 'proposing a task',
    run: approvals.runner(TOOL_NAME, prepareTask),
  };
}
