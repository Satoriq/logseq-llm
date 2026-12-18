import type { PrivacyPills } from '../policy/privacy-levels.ts';

/** The config-file rules that sit outside the Local/Cloud/None settings lists. */
export type PluginEnginePrivacyStaticRules = {
  deny: string[];
  allow: string[];
};

/**
 * Complete privacy inputs exported by the Companion for one explicitly named
 * graph. The plugin validates and persists this as its own state; no caller
 * may infer a policy from a partial settings response.
 */
export type PluginEnginePrivacySnapshotInput = {
  graph: string;
  staticRules: PluginEnginePrivacyStaticRules;
  pills: PrivacyPills;
  /**
   * The global content-review terms that protect note text before it reaches
   * a local plugin model. They are part of the imported safety policy, not a
   * general Bridge settings dump.
   */
  bannedWords: string[];
};
