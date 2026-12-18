import { plainOutput } from '../../../../core/src/tools/plain-output.ts';
import type { ApprovalOutcome, ApprovalRequest, ApprovalView } from '../../../../core/src/contracts/approval.ts';
import type { AuditPort } from '../../../../core/src/contracts/audit.ts';
import type { GraphPort } from '../../../../core/src/contracts/graph-port.ts';
import type { GNode, PropertyInfo } from '../../../../core/src/graph/graph-entities.ts';
import { errorMessage } from '../../../../core/src/shared/errors.ts';
import { hasMethods } from '../../../../core/src/shared/guards.ts';
import { plural } from '../../../../core/src/shared/text-format.ts';
import { MAX_FAILURE_DETAIL_CHARS } from '../../../../core/src/shared/text-limits.ts';
import { TOOL_ERROR } from '../../../../core/src/tools/tool-errors.ts';
import type { Policy } from '../privacy/index.ts';
import { ToolInputError } from '../tool-runner/index.ts';
import type { ToolContext, ToolOutput } from '../tool-runner/index.ts';

export { hasMethods } from '../../../../core/src/shared/guards.ts';
export { VisibleNotes } from './visible-notes.ts';

/** What every reviewed write needs. `ensureGraph` must reject a changed graph or privacy snapshot. */
export type ReviewedWritePorts = {
  reader: GraphPort<GNode, PropertyInfo>;
  policy: Policy;
  ensureGraph: () => Promise<void>;
  audit: AuditPort;
};

export function hasWritePorts(options: Partial<ReviewedWritePorts> | undefined): boolean {
  return Boolean(options?.reader && options.policy && options.audit) && hasMethods(options, ['ensureGraph']);
}

/** Refuses a misspelled or unsupported field, so a model learns it was not used. */
export function assertOnlyFields(
  args: Record<string, unknown>,
  allowed: readonly string[],
  message: (field: string) => string,
): void {
  const unknown = Object.keys(args).find((key) => !allowed.includes(key));
  if (unknown !== undefined) throw new ToolInputError(message(unknown));
}

export { plainOutput };

export function requireApproval(context: ToolContext): NonNullable<ToolContext['approve']> {
  if (!context.approve) throw new ToolInputError(TOOL_ERROR.writesNeedPanel);

  return context.approve;
}

/** Thrown by a change the user stopped while it was being applied. */
export class WriteStopped extends Error {
  /** What the model is told. */
  readonly text: string;

  constructor(text: string, detail = 'nothing applied') {
    super(detail);
    this.name = 'WriteStopped';
    this.text = text;
  }
}

/** A change the user approved and that is now being applied. */
export type ApprovedChange = {
  signal: AbortSignal | undefined;
  isStopped: () => boolean;
  progress: (done: number, total: number) => void;
};

/** `detail` goes on the approval card and `text` to the model. */
export type WriteReport = { detail: string; text: string };

export type ReviewedWrite = {
  tool: string;
  /** The change in a sentence: "The user rejected this deletion". */
  noun: string;
  card: Omit<ApprovalRequest, 'tool' | 'alwaysAsk'>;
  targetUuids: string[];
  /** Added to the text of a declined change. */
  declinedAdvice?: string;
  /** Must check again that every target is unchanged and still visible. */
  apply: (change: ApprovedChange) => Promise<WriteReport & { createdUuids?: string[] }>;
  /** How a failure is reported; by default "Logseq refused the <noun>: <detail>". */
  refused?: (detail: string) => WriteReport;
};

type WriteResult = WriteReport & { outcome: ApprovalOutcome; createdUuids?: string[] };

async function applyApproved(write: ReviewedWrite, change: ApprovedChange): Promise<WriteResult> {
  try {
    return { outcome: 'applied', ...(await write.apply(change)) };
  } catch (error) {
    if (error instanceof WriteStopped) return { outcome: 'aborted', detail: error.message, text: error.text };

    const detail = errorMessage(error, `Logseq refused the ${write.noun}`);
    const report = write.refused?.(detail) ?? { detail, text: `Logseq refused the ${write.noun}: ${detail}` };
    return { outcome: 'failed', ...report };
  }
}

export function declinedText(write: Pick<ReviewedWrite, 'noun' | 'declinedAdvice'>, isAborted: boolean): string {
  const verb = isAborted ? 'aborted' : 'rejected';
  return `The user ${verb} this ${write.noun}; nothing was changed.${write.declinedAdvice ?? ''}`;
}

async function recordResult(
  { context, audit, view }: { context: ToolContext; audit: AuditPort; view: ApprovalView },
  write: ReviewedWrite,
  result: WriteResult,
): Promise<void> {
  context.resolved?.(view, result.outcome, result.detail.slice(0, MAX_FAILURE_DETAIL_CHARS));
  await audit.record({
    kind: 'write',
    chatId: context.chatId ?? 'plugin',
    ...(context.turnId === undefined ? {} : { turnId: context.turnId }),
    ...(context.client === undefined ? {} : { client: context.client }),
    tool: write.tool,
    outcome: result.outcome,
    targetUuids: [...write.targetUuids, ...(result.createdUuids ?? [])],
    locality: context.locality,
  });
}

/**
 * The one path a browser-local change takes: it always shows its card, applies
 * only after the user accepts it, and leaves an audit receipt whatever happens.
 */
export async function runReviewedWrite(
  context: ToolContext,
  audit: AuditPort,
  write: ReviewedWrite,
): Promise<ToolOutput> {
  const { view, decision } = await requireApproval(context)({ ...write.card, tool: write.tool, alwaysAsk: true });
  const isStopped = (): boolean => context.signal?.aborted === true || decision.signal?.aborted === true;
  let result: WriteResult;

  if (decision.decision === 'apply' && !isStopped()) {
    const progress = (done: number, total: number): void => context.progress?.(view, done, total);
    result = await applyApproved(write, { signal: decision.signal, isStopped, progress });
  } else {
    const isAborted = decision.reason === 'aborted' || isStopped();
    result = {
      outcome: isAborted ? 'aborted' : 'rejected',
      detail: isAborted ? 'nothing applied' : (decision.reason ?? 'rejected'),
      text: declinedText(write, isAborted),
    };
  }

  await recordResult({ context, audit, view }, write, result);
  return plainOutput(result.text);
}

/**
 * Applies a change item by item. Stop ends it between items, and a failure
 * says how many were already done.
 */
export function inSteps<Item>(
  items: readonly Item[],
  names: { noun: string; done: string; unit: string },
  step: (item: Item) => Promise<void>,
): Required<Pick<ReviewedWrite, 'apply' | 'refused'>> {
  let completed = 0;
  const count = (): string => `${completed} ${plural(completed, names.unit)}`;
  return {
    apply: async (change) => {
      for (const item of items) {
        if (change.isStopped()) {
          throw new WriteStopped(
            `The user aborted this ${names.noun} after ${count()}; the rest were not changed.`,
            `${completed} of ${items.length} ${names.unit}s`,
          );
        }

        await step(item);
        completed += 1;
        change.progress(completed, items.length);
      }

      return { detail: `${completed} ${names.unit}s`, text: `Applied: ${names.done} ${count()}.` };
    },
    refused: (detail) => ({ detail, text: `Logseq refused the ${names.noun} after ${count()}: ${detail}` }),
  };
}
