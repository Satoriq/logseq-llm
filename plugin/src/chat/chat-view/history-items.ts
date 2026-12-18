import { BRIDGE_EVENT } from '../../../../core/src/contracts/bridge-events.ts';
import type { BridgeEvent, ChatState, StoredMessage } from '../../contracts/plugin-contracts.ts';

/** One thing a stored chat shows, in order. */
export type HistoryItem =
  | { kind: 'message'; message: StoredMessage; previous: StoredMessage | undefined }
  | { kind: 'event'; event: BridgeEvent };

/**
 * The response cursor was captured before activity was read. A very new event can therefore
 * already be on disk, but must still arrive once through the active subscription.
 */
function pastActivity({ activity = [], epoch, lastSeq }: ChatState): BridgeEvent[] {
  return activity.filter((event) => event.epoch !== epoch || event.seq <= lastSeq);
}

/** Events without a turn are under the empty id. */
function byTurn(events: readonly BridgeEvent[]): Map<string, BridgeEvent[]> {
  const turns = new Map<string, BridgeEvent[]>();

  for (const event of events) {
    const turnId = event.turnId ?? '';
    const turn = turns.get(turnId);
    if (turn) turn.push(event);
    else turns.set(turnId, [event]);
  }

  return turns;
}

/** Puts each saved work receipt between its request and saved response, just as it appeared live. */
export function historyItems(state: ChatState): HistoryItem[] {
  const unplaced = byTurn(pastActivity(state));

  const takeTurn = (turnId: string | undefined): HistoryItem[] => {
    if (!turnId) return [];

    const events = unplaced.get(turnId) ?? [];
    unplaced.delete(turnId);
    return events.map((event) => ({ kind: 'event', event }));
  };

  const placed = state.messages.flatMap((message, index): HistoryItem[] => {
    const item: HistoryItem = { kind: 'message', message, previous: state.messages[index - 1] };
    const work = takeTurn(message.meta?.turnId);
    // Older user messages may not carry their turn id; their matching assistant reply does.
    return message.role === 'assistant' ? [...work, item] : [item, ...work];
  });
  const withoutTurn = unplaced.get('') ?? [];
  unplaced.delete('');
  const rest = [...[...unplaced.values()].flat(), ...withoutTurn];
  return [...placed, ...rest.map((event): HistoryItem => ({ kind: 'event', event }))];
}

/** Change cards whose provider process is gone: asked for, never resolved, and no longer waiting. */
export function abandonedApprovals(state: ChatState): string[] {
  const known = new Set((state.approvals ?? []).map((approval) => approval.id));
  const requested = new Set<string>();

  for (const event of pastActivity(state)) {
    if (event.type === BRIDGE_EVENT.approvalRequest) requested.add(event.data.id);
    if (event.type === BRIDGE_EVENT.approvalResolved) known.add(event.data.id);
  }

  return [...requested].filter((id) => !known.has(id));
}
