import type { Policy } from '../privacy-policy/index.ts';
import type { PrivacyPills } from '../../../../core/src/policy/privacy-levels.ts';

/** The Local, Cloud and None lists from the plugin settings, as you typed them. */
export type Pills = PrivacyPills;

export type PrivacyRulesOptions = {
  file: string;
  policy: Policy;
  fixed: number;
  changed?: () => void;
  writeGraphs?: string[];
};

/**
 * `rules` are the lists saved before the panel synced its own (used only for a graph the panel
 * hasn't synced yet); `syncedGraphs` are the graphs whose lists came from the panel.
 */
export type PrivacyState = { rules: Pills; fixed: number; writeGraphs: string[]; syncedGraphs: string[] };
export type StoredPrivacy = { pills: Pills; writeGraphs?: string[]; graphs: Map<string, Pills> };
