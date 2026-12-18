import { tagsEdn, tagsIn } from '../graph-write-text.ts';
import type { ToolDef } from '../tool-contracts/index.ts';
import { AiTag } from './ai-tag.ts';
import { ApprovalFlow } from './approval-flow.ts';
import { createPageTool } from './create-page.ts';
import { createTaskTool } from './create-task.ts';
import { GraphWriter } from './graph-writer.ts';
import { insertBlocksTool } from './insert-blocks.ts';
import { markPageTool } from './mark-page.ts';
import { forgetTool, rememberTool } from './memory-tools.ts';
import { moveBlocksTool } from './move-blocks.ts';
import { createPropertyTool, updatePropertySchemaTool } from './property-tools.ts';
import { removeBlocksTool } from './remove-blocks.ts';
import { removePagesTool } from './remove-pages.ts';
import { renamePageTool } from './rename-page.ts';
import { prepareSavedChat, SAVE_CHAT } from './save-chat.ts';
import { createTagTool, updateTagTool } from './tag-tools.ts';
import type { GraphActions, GraphWrites, WriteToolDeps } from './types.ts';
import { updateBlocksTool } from './update-blocks.ts';
import { updatePageTool } from './update-page.ts';
import { VisibleNotes } from './visible-notes.ts';
import { contentWarnings } from './written-content.ts';

export { AUTO_GRACE_MS } from './approval-flow.ts';
export { MARK_TOOL } from './mark-page.ts';
export { CHAT_TAG } from './save-chat.ts';
export { normalizeOutline } from '../graph-write-text.ts';
export type { GraphActions, OwnBlocks, SaveChatInput, WriteToolDeps } from './types.ts';

/**
 * Write tools. Nothing is written until you click Apply on the card in the panel; approval-flow.ts
 * runs that sequence and each tool's file prepares its own card. The top block of whatever the AI
 * writes is tagged #ai by default (config "aiTag"); blocks under an already-tagged block are not tagged again,
 * so a poem keeps one tag on its title.
 */

export const DEFAULT_AI_TAG = 'ai';
const COMMENT_TAG = 'Comment';

/** Adds a reply as one block. The user has already approved its text. */
async function postReply(
  dependencies: WriteToolDeps,
  aiTag: AiTag,
  { uuid, content, comment }: { uuid: string; content: string; comment: boolean },
): Promise<string[]> {
  await dependencies.ensureGraph();
  const writer = GraphWriter.forOpenGraph(dependencies);
  const tag = await aiTag.forWrite(writer);
  const tags = [...(comment ? [COMMENT_TAG] : []), ...(tag ? [tag.title] : [])];
  const cliResult = await writer.apply(['upsert', 'block'], {
    'target-uuid': uuid.toLowerCase(),
    pos: comment ? 'sibling' : 'last-child',
    content,
    ...(tags.length ? { 'update-tags': tagsEdn(tags) } : {}),
  });
  return writer.resultUuids(cliResult);
}

function graphActions(dependencies: WriteToolDeps, approvals: ApprovalFlow, aiTag: AiTag): GraphActions {
  const saveChat = approvals.runner(SAVE_CHAT, prepareSavedChat);

  return {
    recentlyWritten: (id) => aiTag.wasWritten(dependencies.graph, id),
    saveChat: (input, toolContext) => saveChat(input, toolContext),
    replyWarnings: async (text, toolContext) => [
      ...tagsIn(text)
        .filter((tag) => dependencies.policy.isProtectedTag(tag))
        .map((tag) => `Contains #${tag}, one of your privacy tags.`),
      ...(await contentWarnings(new VisibleNotes(dependencies, toolContext.locality), text)),
    ],
    postReply: (uuid, content, comment) => postReply(dependencies, aiTag, { uuid, content, comment }),
    undoChange: (approvalId) => approvals.undo(approvalId),
  };
}

export function graphWrites(dependencies: WriteToolDeps): GraphWrites {
  const aiTag = new AiTag(dependencies.aiTag ?? DEFAULT_AI_TAG);
  const approvals = new ApprovalFlow(dependencies, aiTag);
  const { editorActions, memory } = dependencies;

  return {
    tools: [
      insertBlocksTool(approvals),
      updateBlocksTool(approvals),
      updatePageTool(approvals),
      moveBlocksTool(approvals),
      ...(editorActions ? [renamePageTool(approvals, editorActions)] : []),
      createTaskTool(approvals),
      createPageTool(approvals),
      createTagTool(approvals),
      updateTagTool(approvals),
      createPropertyTool(approvals),
      updatePropertySchemaTool(approvals),
      removeBlocksTool(approvals),
      removePagesTool(approvals),
      ...(memory ? [rememberTool(approvals, memory), forgetTool(approvals, memory)] : []),
    ],
    localTools: [markPageTool(approvals)],
    actions: graphActions(dependencies, approvals, aiTag),
  };
}

export function writeTools(dependencies: WriteToolDeps): ToolDef[] {
  return graphWrites(dependencies).tools;
}
