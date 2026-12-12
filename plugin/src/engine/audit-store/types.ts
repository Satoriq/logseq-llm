import type { AuditEntry } from '../../../../core/src/contracts/audit.ts';
import type { ExclusiveLock, KeyValueStore } from '../../../../core/src/contracts/storage-port.ts';

/** Increment only with an explicit migration of this plugin-owned audit format. */
export const PLUGIN_ENGINE_AUDIT_LOG_VERSION = 1 as const;

/**
 * One durable, content-free receipt. The `entry` fields are flattened so a
 * JSONL line cannot carry an arbitrary nested payload beside the shared audit
 * contract.
 */
export type PluginEngineAuditRecord = AuditEntry & {
  version: typeof PLUGIN_ENGINE_AUDIT_LOG_VERSION;
  recordedAt: number;
};

/** The store is portable; production construction supplies scoped FileStorage and Web Locks. */
export type PluginEngineAuditStoreOptions = {
  storage: KeyValueStore;
  lock: ExclusiveLock;
  now?: () => number;
};
