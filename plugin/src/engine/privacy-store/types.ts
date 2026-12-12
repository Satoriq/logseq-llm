import type { ExclusiveLock, KeyValueStore } from '../../../../core/src/contracts/storage-port.ts';
import type { PluginEnginePrivacySnapshotInput, PluginEnginePrivacyStaticRules } from '../../../../core/src/contracts/plugin-engine-privacy.ts';

/** Increment only with an explicit migration for the plugin's own privacy snapshot. */
export const PLUGIN_PRIVACY_SNAPSHOT_VERSION = 3 as const;

/** The config-file rules that sit outside the Local/Cloud/None settings lists. */
export type PluginPrivacyStaticRules = PluginEnginePrivacyStaticRules;

/** All user-supplied privacy inputs needed to construct the shared Policy. */
export type PluginPrivacySnapshotInput = PluginEnginePrivacySnapshotInput;

/** A complete, durable plugin privacy-policy state. It is never inferred from defaults. */
export type PluginPrivacySnapshot = PluginPrivacySnapshotInput & {
  version: typeof PLUGIN_PRIVACY_SNAPSHOT_VERSION;
  updatedAt: number;
};

export type PluginPrivacySnapshotStoreOptions = {
  storage: KeyValueStore;
  lock: ExclusiveLock;
  now?: () => number;
};
