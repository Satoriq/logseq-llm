import { objectInput } from '../../../../core/src/tools/input-schema.ts';
import { randomUUID } from 'node:crypto';
import { unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isUuid } from '../../graph/graph-reader/index.ts';
import { displayText, plural } from '../../../../core/src/shared/text-format.ts';
import { MAX_QUOTED_TEXT_CHARS } from '../../../../core/src/shared/text-limits.ts';
import { cliMessage } from '../cli-result-utils.ts';
import { MAX_OUTLINE_CHARACTERS, normalizeOutline, tagsEdn } from '../graph-write-text.ts';
import { argString, ToolInputError } from '../tool-contracts/index.ts';
import type { ToolDef } from '../tool-contracts/index.ts';
import type { ApprovalFlow, WriteCall } from './approval-flow.ts';
import type { GraphWriter } from './graph-writer.ts';
import { readDestination, readPosition, resolveInsertPlace, type InsertPlace } from './insert-place.ts';
import type { Applied, Prepared } from './types.ts';
import { checkContent, refuseLooseningTags } from './written-content.ts';

const TOOL_NAME = 'insert_blocks';

const INPUT_SCHEMA: ToolDef['inputSchema'] = objectInput(
  {
    page: { type: 'string', description: 'Title of an existing page' },
    parent_uuid: { type: 'string', description: 'Block uuid ([id:...] from a read)' },
    position: { type: 'string', enum: ['last-child', 'first-child', 'after'] },
    markdown: { type: 'string', description: 'Outline, e.g. "- Summary\\n  - point one"' },
  },
  ['markdown'],
);

type InsertPlan = { place: InsertPlace; options: Record<string, string>; blocks: number };

/**
 * The turn prefix lets chat deletion remove a file left behind by a crash, without touching
 * another chat's pending write. A non-chat caller gets an isolated generated prefix.
 */
function blocksFilePath({ writer, toolContext }: WriteCall): string {
  const { turnId } = toolContext;
  const turnIdentifier = turnId && isUuid(turnId) ? turnId.toLowerCase() : randomUUID();
  return join(writer.dependencies.runDir, `blocks-${turnIdentifier}-${randomUUID()}.md`);
}

/** Asks Logseq for a dry run; returns warnings about pages the change would create. */
async function previewInsert(writer: GraphWriter, options: InsertPlan['options']): Promise<string[]> {
  const previewResult = await writer.run(['upsert', 'block'], { ...options, 'dry-run': true });
  if (!previewResult.ok) throw new ToolInputError(`Logseq rejected the preview: ${cliMessage(previewResult)}`);

  const newPageTitles = (previewResult.json as { data?: Record<string, unknown> } | null)?.data?.['would-create-pages'];
  if (!Array.isArray(newPageTitles) || newPageTitles.length === 0) return [];

  return [`Will create new page(s): ${newPageTitles.map(String).join(', ')}`];
}

async function applyInsert(writer: GraphWriter, { place, options, blocks }: InsertPlan): Promise<Applied> {
  const uuids = await writer.resultUuids(await writer.apply(['upsert', 'block'], options));
  const blockIds = uuids.length ? `: ${uuids.map((uuid) => `[id:${uuid}]`).join(', ')}` : '';
  return {
    summary: `added ${blocks} block(s)${blockIds}`,
    short: `added ${blocks} ${plural(blocks, 'block')}`,
    targetUuids: [...place.targetUuids, ...uuids],
    created: uuids,
  };
}

async function prepareInsert(call: WriteCall): Promise<Prepared> {
  const { toolArguments, writer, notes } = call;
  const destination = readDestination(toolArguments, 'give');
  const position = readPosition(toolArguments, destination.parentUuid !== undefined);
  const outline = argString(toolArguments, 'markdown', { required: true, max: MAX_OUTLINE_CHARACTERS });
  const { markdown, blocks } = normalizeOutline(outline);
  refuseLooseningTags(notes.policy, markdown);
  const contentWarnings = await checkContent(notes, markdown);
  const place = await resolveInsertPlace(call, { ...destination, position });

  const blocksFile = blocksFilePath(call);
  await writeFile(blocksFile, `${markdown}\n`, { mode: 0o600 });
  const cleanup = (): Promise<void> => unlink(blocksFile).catch(() => undefined);

  const options = {
    pos: position === 'after' ? 'sibling' : position,
    ...(place.aiTagTitle ? { 'update-tags': tagsEdn([place.aiTagTitle]) } : {}),
    ...place.options,
    'blocks-file': blocksFile,
  };

  try {
    const previewWarnings = await previewInsert(writer, options);
    return {
      approval: {
        tool: TOOL_NAME,
        title: `Add ${blocks} ${plural(blocks, 'block')} ${place.summary}`,
        target: place.target,
        body: { kind: 'blocks', text: markdown },
        warnings: [...contentWarnings, ...previewWarnings],
      },
      targetUuids: place.targetUuids,
      cleanup,
      apply: () => applyInsert(writer, { place, options, blocks }),
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export function insertBlocksTool(approvals: ApprovalFlow): ToolDef {
  return {
    name: TOOL_NAME,
    kind: 'write',
    description:
      'Propose adding blocks to the graph. The user sees a preview and must approve it. Give either "page" (adds at the end of that page, or at the start with position "first-child") ' +
      'or "parent_uuid" (adds as children of that block, or right after it with position "after"). "markdown" is a Logseq outline: "- block" lines, two spaces per level for children.',
    inputSchema: INPUT_SCHEMA,
    label: ({ page }) =>
      `proposing new blocks${page ? ` on "${displayText(page).slice(0, MAX_QUOTED_TEXT_CHARS)}"` : ''}`,
    run: approvals.runner(TOOL_NAME, prepareInsert),
  };
}
