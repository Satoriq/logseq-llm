import type { PrivacyLevel } from '../../contracts/plugin-contracts.ts';
import type { PluginPrivacySnapshotUpdater } from '../../engine/privacy-store/index.ts';
import type { PluginPrivacySnapshotInput } from '../../engine/privacy-store/types.ts';
import { addPill } from '../plugin-settings-schema/index.ts';
import { LINE_BREAK } from '../../../../core/src/shared/text-patterns.ts';

/** The parts of a privacy policy the settings card edits. Graph, version and timestamps stay the store's. */
type PolicyLists = Pick<PluginPrivacySnapshotInput, 'staticRules' | 'pills' | 'bannedWords'>;

function policyLists(current: PolicyLists): PolicyLists {
  return { staticRules: current.staticRules, pills: current.pills, bannedWords: current.bannedWords };
}

/*
 * Each edit is applied to the latest stored policy inside the store's lock, not to what the card last showed,
 * so two quick edits never undo each other.
 */

export function addRule(level: PrivacyLevel, text: string): PluginPrivacySnapshotUpdater {
  return (current) => ({
    ...policyLists(current),
    pills: { ...current.pills, [level]: addPill(current.pills[level], text) },
  });
}

export function removeRule(level: PrivacyLevel, rule: string): PluginPrivacySnapshotUpdater {
  return (current) => ({
    ...policyLists(current),
    pills: { ...current.pills, [level]: current.pills[level].filter((candidate) => candidate !== rule) },
  });
}

/** Adds a banned word unless the list already has it in any letter case. */
export function addBannedWord(word: string): PluginPrivacySnapshotUpdater {
  return (current) => {
    const key = word.toLocaleLowerCase();
    const isListed = current.bannedWords.some((candidate) => candidate.toLocaleLowerCase() === key);
    return { ...policyLists(current), bannedWords: isListed ? current.bannedWords : [...current.bannedWords, word] };
  };
}

export function removeBannedWord(word: string): PluginPrivacySnapshotUpdater {
  return (current) => ({
    ...policyLists(current),
    bannedWords: current.bannedWords.filter((candidate) => candidate !== word),
  });
}

export function replaceStaticRules(deny: readonly string[], allow: readonly string[]): PluginPrivacySnapshotUpdater {
  return (current) => ({ ...policyLists(current), staticRules: { deny: [...deny], allow: [...allow] } });
}

/** One rule per non-blank line, trimmed. */
export function ruleLines(text: string): string[] {
  return text
    .split(LINE_BREAK)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}
