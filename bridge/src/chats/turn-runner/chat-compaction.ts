import { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import { HTTP_STATUS } from '../../../../core/src/contracts/http-status.ts';
import { formatThousands } from '../../../../core/src/shared/text-format.ts';
import type { AuditLog } from '../../observability/audit-log/index.ts';
import type { CompactResult, Provider } from '../../providers/provider-types.ts';
import type { EventLog } from '../chat-event-log/index.ts';
import { TurnError } from './turn-error.ts';

const TRAILING_PARENTHETICAL = / \(.*\)$/u;

export type CompactingProvider = Provider & { compact: NonNullable<Provider['compact']> };

export type CompactionRequest = {
  chatId: string;
  provider: CompactingProvider;
  model: string;
  signal: AbortSignal;
};

export function requireCompaction(provider: Provider): CompactingProvider {
  if (!provider.compact) {
    throw new TurnError(
      HTTP_STATUS.badRequest,
      `${provider.label} can't compress its context: it gets the chat again each turn`,
    );
  }

  return provider as CompactingProvider;
}

/** Compresses one chat in the provider's own session, then says how much smaller it became. */
export async function compactChat(
  request: CompactionRequest,
  { events, audit }: { events: EventLog; audit: AuditLog },
): Promise<CompactResult> {
  const { chatId, provider, model, signal } = request;
  const recordOutcome = (outcome: string): Promise<void> =>
    audit.record({ kind: 'compact', chatId, provider: provider.id, model, outcome });

  try {
    const result = await provider.compact({ chatId, model, signal });
    const { preTokens, postTokens } = result;
    const hasSizes = preTokens !== undefined && postTokens !== undefined;
    const sizes = hasSizes ? `: about ${formatThousands(preTokens)} → ${formatThousands(postTokens)} tokens` : '';
    const name = provider.label.replace(TRAILING_PARENTHETICAL, '');
    events.append(BRIDGE_EVENT.notice, { message: `${name} compressed this chat's earlier context${sizes}.` });
    await recordOutcome(hasSizes ? `${preTokens} → ${postTokens} tokens` : 'done');
    return result;
  } catch (error) {
    const isCancelled = signal.aborted;
    await recordOutcome(isCancelled ? 'cancelled' : 'failed');
    throw isCancelled
      ? new TurnError(HTTP_STATUS.conflict, 'compressing was stopped')
      : new TurnError(HTTP_STATUS.badGateway, (error as Error).message);
  }
}
