/** A content-free audit receipt. Durable storage remains a runtime concern. */
export type AuditEntry = {
  kind: 'turn.start' | 'turn.end' | 'tool' | 'write' | 'consent' | 'settings' | 'compact';
  chatId: string;
  turnId?: string;
  provider?: string;
  model?: string;
  effort?: string;
  locality?: 'local' | 'cloud';
  /** Block/page UUIDs whose content was sent to the model. */
  sentUuids?: string[];
  /** Count of items privacy hid; no ids, so the receipt itself leaks nothing. */
  hiddenCount?: number;
  tool?: string;
  outcome?: string;
  /** Blocks/pages a write touched (ids only). */
  targetUuids?: string[];
  /** Web search was on for the turn; queries are never logged. */
  web?: boolean;
  /** The connected app that made this write. */
  client?: string;
};

export type AuditPort = {
  record(entry: AuditEntry): Promise<void>;
};
