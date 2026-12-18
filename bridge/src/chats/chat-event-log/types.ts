import type { BridgeEvent } from '../../../../core/src/contracts/bridge-events.ts';

/** An event that may be streamed to a panel or stored as a durable activity receipt (see the core contract). */
export type { BridgeEvent } from '../../../../core/src/contracts/bridge-events.ts';

export type SinceResult = {
  events: BridgeEvent[];
  /** True when events after `after` were already dropped; the client should reload the transcript. */
  gap: boolean;
};
