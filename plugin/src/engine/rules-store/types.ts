import type { ExclusiveLock, KeyValueStore } from '../../../../core/src/contracts/storage-port.ts';

/** Increment only with an explicit migration of plugin-owned custom rule overrides. */
export const PLUGIN_ENGINE_RULE_OVERRIDE_VERSION = 1 as const;

/** One explicit replacement for a caller-supplied built-in prompt. */
export type PluginEngineRuleOverride = {
  version: typeof PLUGIN_ENGINE_RULE_OVERRIDE_VERSION;
  text: string;
  updatedAt: number;
};

export type PluginEngineRuleOverrideStoreOptions = {
  storage: KeyValueStore;
  lock: ExclusiveLock;
  now?: () => number;
};
