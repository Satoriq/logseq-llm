/** An event that may be streamed to a panel or stored as a durable activity receipt. */
export type BridgeEvent = {
  seq: number;
  /** Changes every time the bridge starts; a client that sees a new epoch reloads the chat. */
  epoch: string;
  type: string;
  ts: number;
  turnId?: string;
  data: Record<string, unknown>;
};

export type SinceResult = {
  events: BridgeEvent[];
  /** True when events after `after` were already dropped; the client should reload the transcript. */
  gap: boolean;
};
