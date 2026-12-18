import type { ContentReview } from '../../approvals/content-review/index.ts';
import { ReviewAbortedError } from '../../approvals/content-review/index.ts';
import { workerPrompt } from '../../automation/graph-request-worker/index.ts';
import type { Settings } from '../../configuration/bridge-settings/index.ts';
import { memoryForPrompt, memoryOffSection, memorySection } from '../../memory/memory-page/index.ts';
import type { MemoryPage } from '../../memory/memory-page/index.ts';
import type { AuditLog } from '../../observability/audit-log/index.ts';
import type { Instructions } from '../../prompts/custom-instructions.ts';
import type { TurnInfo } from '../../providers/provider-types.ts';

export type TurnPromptDependencies = {
  instructions: Instructions;
  settings: Settings;
  audit: AuditLog;
  review: ContentReview;
  memory?: MemoryPage | undefined;
};

/** Builds the system prompt of a turn: instructions, then the reviewed memory page, then the worker rules. */
export function createSystemPrompt(dependencies: TurnPromptDependencies): (turn: TurnInfo) => Promise<string> {
  return async (turn) => {
    const prompt = await promptWithMemory(dependencies, turn);
    return turn.mode === 'worker' ? `${prompt}\n\n${workerPrompt()}` : prompt;
  };
}

async function promptWithMemory(dependencies: TurnPromptDependencies, turn: TurnInfo): Promise<string> {
  const { instructions, settings, review, memory } = dependencies;
  if (!memory) return instructions.systemPrompt();

  // "Memory sent with each message": Off sends one line saying where the page is, nothing from it.
  const memoryWords = await settings.memoryWords();
  if (memoryWords === 0 || turn.memoryChars === 0) return instructions.systemPrompt(memoryOffSection(memory.title));

  const view = await memory.view(turn.locality, turn.memoryChars);
  // Cut to the word budget and drop the ids first, so the banned-word check sees exactly what is sent.
  const promptMemory = memoryForPrompt(view.text, turn.cliMemoryWords ?? memoryWords);
  const text = promptMemory.slice(0, turn.memoryChars);

  reportMemoryLimit(turn, [view.text, promptMemory], text.length < promptMemory.length);
  if (!turn.preview && text !== '') await auditMemory(dependencies.audit, turn, view);

  const reviewed = await review.reviewText(text, {
    chatId: turn.chatId,
    turnId: turn.turnId,
    preview: !!turn.preview,
    what: `your memory page "${memory.title}"`,
  });
  if (reviewed.aborted) throw new ReviewAbortedError();

  return instructions.systemPrompt(memorySection(memory.title, { ...view, text: reviewed.text }));
}

async function auditMemory(
  audit: AuditLog,
  { chatId, turnId, locality }: TurnInfo,
  view: { sentUuids: string[]; hiddenCount: number },
): Promise<void> {
  if (view.sentUuids.length === 0) return;

  await audit.record({
    kind: 'tool',
    chatId,
    turnId,
    tool: 'memory',
    locality,
    sentUuids: view.sentUuids,
    hiddenCount: view.hiddenCount,
  });
}

function reportMemoryLimit(turn: TurnInfo, sources: string[], truncated: boolean): void {
  if (truncated || sources.some((source) => source.includes('more on the page: read it with read_memory'))) {
    turn.notice?.(
      'Memory limit reached. Only part of the page is in this prompt. Use read_memory for more or adjust Memory in Settings.',
      'memory.truncated',
    );
  }
}
