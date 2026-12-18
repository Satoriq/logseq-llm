import { safeException } from '../../observability/bridge-logger/graph-exception.ts';
import { GraphError } from '../../graph/graph-reader/index.ts';
import { log } from '../../observability/bridge-logger/index.ts';
import { setTimeout as delay } from 'node:timers/promises';
import type { ContentReview } from '../../approvals/content-review/index.ts';
import { ReviewAbortedError } from '../../approvals/content-review/index.ts';
import type { ContextItem } from '../../chats/chat-store/index.ts';
import { MAX_CONTEXT_CHARS, renderAttachedContextUpdates } from '../../chats/context-renderer.ts';
import type { AttachedContextVersion, IncrementalAttachedContext } from '../../chats/context-renderer.ts';
import type { AuditLog } from '../../observability/audit-log/index.ts';
import type { TurnInfo } from '../../providers/provider-types.ts';
import type { ReadToolDeps } from '../../tools/graph-read-contracts.ts';

const MAX_CONTEXT_RECIPIENTS = 160;
const MAX_CONTEXT_VERSIONS_PER_RECIPIENT = 100;

type ContextVersions = Map<string, AttachedContextVersion>;

export type AttachedContextDependencies = {
  graph: ReadToolDeps;
  review: ContentReview;
  audit: AuditLog;
};

function versionKey(entry: AttachedContextVersion): string {
  return `${entry.uuid}:${entry.metadata ? 'm' : ''}${entry.text ? 't' : ''}`;
}

/**
 * Renders the pages attached to a message. The cache holds UUIDs, requested view flags and SHA-256
 * fingerprints only. It makes repeated page context incremental without keeping another copy of the
 * user's graph text in memory.
 */
export class AttachedContext {
  readonly #dependencies: AttachedContextDependencies;
  readonly #versionsByRecipient = new Map<string, ContextVersions>();

  constructor(dependencies: AttachedContextDependencies) {
    this.#dependencies = dependencies;
  }

  /** The recipient no longer holds what it was sent, so the next message repeats it in full. */
  forget(chatId: string, recipient: string): void {
    this.#versionsByRecipient.delete(`${chatId}:${recipient}`);
  }

  async render(items: ContextItem[], turn: TurnInfo): Promise<string> {
    if (!items.some((item) => item.metadata || item.text)) return '';

    if (turn.attachedChars === 0) {
      turn.notice?.(
        'Attached notes omitted because the context budget is zero. Check Limits and timeouts.',
        'context.zero_budget',
      );
      return '';
    }

    const progress = { stage: 'versions', attempt: 1 };

    try {
      return await this.#renderReviewed(items, turn, progress);
    } catch (error) {
      // Abort on a banned-words card stops the turn; nothing may be sent without this context.
      if (error instanceof ReviewAbortedError) throw error;

      const reading = progress.stage === 'ensure-graph' || progress.stage === 'render-item';
      const code = reading ? 'context.graph_read' : 'context.processing';
      log.warn('Attached context failed', { code, ...progress, ...safeException(error) });
      turn.notice?.(
        reading
          ? 'Attached notes omitted because the graph could not be read. Check Logseq and the graph timeout.'
          : 'Attached notes omitted because processing failed. Check the Bridge log for the failed stage.',
        code,
      );
      return '';
    }
  }

  async #renderReviewed(
    items: ContextItem[],
    turn: TurnInfo,
    progress: { stage: string; attempt: number },
  ): Promise<string> {
    const { chatId, turnId, locality } = turn;
    const versions = turn.preview
      ? (this.#versionsByRecipient.get(`${chatId}:${turn.providerId ?? locality}`) ??
        new Map<string, AttachedContextVersion>())
      : this.#versionsFor(turn);
    // Only a recipient that still holds earlier prompts may skip an unchanged page. The others
    // replay typed messages only, so they get every attached page in full each time.
    const known = turn.keepsContext === true ? [...versions.values()] : [];
    const read = () =>
      renderAttachedContextUpdates(this.#dependencies.graph, items, {
        locality,
        known,
        stage: (stage) => {
          progress.stage = stage;
        },
        maxChars: turn.attachedChars,
      });
    // A transient CLI error can occur during a Logseq refresh. Retry only the read,
    // never repeat review or audit, and leave timeout retries to the CLI.
    const graph = this.#dependencies.graph.reader.graph;
    const rendered = await read().catch(async (error: unknown) => {
      if (
        !(error instanceof GraphError) ||
        !/^(graph-not-open|graph-unavailable|exit-1|busy|server-unavailable)$/iu.test(error.code)
      ) {
        throw error;
      }

      log.warn('Attached context retry', { stage: progress.stage, attempt: progress.attempt, ...safeException(error) });
      await delay(250);
      if (this.#dependencies.graph.reader.graph !== graph) throw error;

      progress.attempt++;
      return read();
    });

    progress.stage = 'notify';

    if (rendered.truncated) {
      turn.notice?.(
        `Context limit reached. Selected notes were truncated at ${turn.attachedChars ?? MAX_CONTEXT_CHARS} characters. Ask for the remaining blocks or adjust the attached notes percentage.`,
        'context.truncated',
      );
    }

    progress.stage = 'review';
    const reviewed = await this.#dependencies.review.reviewText(rendered.output.text, {
      chatId,
      turnId,
      preview: !!turn.preview,
      what: 'the page and blocks attached to your message',
    });
    if (reviewed.aborted) throw new ReviewAbortedError();

    // A denied banned-word block must be retried next time, not remembered as model context.
    // Otherwise each complete changed item becomes the new baseline for this one recipient.
    if (!turn.preview && reviewed.denied === 0) {
      progress.stage = 'audit';
      await this.#auditSent(rendered, turn);
      progress.stage = 'remember';
      rememberDelivered(versions, rendered);
    }

    return reviewed.text;
  }

  #versionsFor({ chatId, providerId, locality }: TurnInfo): ContextVersions {
    const recipientKey = `${chatId}:${providerId ?? locality}`;
    const known = this.#versionsByRecipient.get(recipientKey);
    if (known) return known;

    if (this.#versionsByRecipient.size >= MAX_CONTEXT_RECIPIENTS) deleteOldest(this.#versionsByRecipient);

    const versions: ContextVersions = new Map();
    this.#versionsByRecipient.set(recipientKey, versions);
    return versions;
  }

  async #auditSent({ output }: IncrementalAttachedContext, { chatId, turnId, locality }: TurnInfo): Promise<void> {
    if (output.sentUuids.length === 0) return;

    await this.#dependencies.audit.record({
      kind: 'tool',
      chatId,
      turnId,
      tool: 'context',
      locality,
      sentUuids: output.sentUuids,
      hiddenCount: output.hiddenCount,
    });
  }
}

function deleteOldest<Value>(entries: Map<string, Value>): void {
  entries.delete(entries.keys().next().value as string);
}

function rememberDelivered(versions: ContextVersions, rendered: IncrementalAttachedContext): void {
  for (const key of rendered.removals) versions.delete(key);

  for (const version of rendered.updates) {
    versions.delete(versionKey(version));
    versions.set(versionKey(version), version);
  }

  while (versions.size > MAX_CONTEXT_VERSIONS_PER_RECIPIENT) deleteOldest(versions);
}
