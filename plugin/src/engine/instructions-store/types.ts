import type { ExclusiveLock, KeyValueStore } from '../../../../core/src/contracts/storage-port.ts';

/** Increment only with an explicit migration of plugin-owned custom instructions. */
export const PLUGIN_ENGINE_USER_INSTRUCTIONS_VERSION = 1 as const;

/** One explicit user-authored instruction snapshot, never an inferred default prompt. */
export type PluginEngineUserInstructions = {
  version: typeof PLUGIN_ENGINE_USER_INSTRUCTIONS_VERSION;
  text: string;
  updatedAt: number;
};

export type PluginEngineUserInstructionsStoreOptions = {
  storage: KeyValueStore;
  lock: ExclusiveLock;
  now?: () => number;
};
