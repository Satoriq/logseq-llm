import { isStringArray } from '../shared/guards.ts';
import { PRIVATE_TAG } from './privacy-policy.ts';
import type { Levels } from './privacy-policy.ts';
import { parsePill, RuleError } from './privacy-rules.ts';

/** The Local, Cloud and None lists exactly as a settings UI stores them. */
export type PrivacyPills = { local: string[]; cloud: string[]; none: string[] };

export const MAX_PRIVACY_PILLS = 200;

/** Returns a fresh default so callers cannot mutate a shared settings value. */
export function defaultPrivacyPills(): PrivacyPills {
  return { local: [`#${PRIVATE_TAG}`], cloud: [], none: [] };
}

function normalizePillList(rawRules: unknown, level: string): string[] {
  if (!isStringArray(rawRules)) {
    throw new RuleError(`"${level}" must be a list of rules`);
  }

  if (rawRules.length > MAX_PRIVACY_PILLS) {
    throw new RuleError(`"${level}" has too many rules: ${MAX_PRIVACY_PILLS} at most`);
  }

  const seen = new Set<string>();
  return rawRules.flatMap((ruleText) => {
    const { source } = parsePill(ruleText);
    if (seen.has(source.toLowerCase())) return [];

    seen.add(source.toLowerCase());
    return [source];
  });
}

/**
 * Strictly validates all three lists before returning any replacement state.
 * It has no storage side effect; a caller must persist only after this returns.
 */
export function normalizePrivacyPills(raw: unknown): PrivacyPills {
  if (raw === null || typeof raw !== 'object') throw new RuleError('needs the local, cloud and none lists');

  const rawPills = raw as Record<string, unknown>;
  return {
    local: normalizePillList(rawPills.local, 'local'),
    cloud: normalizePillList(rawPills.cloud, 'cloud'),
    none: normalizePillList(rawPills.none, 'none'),
  };
}

/** Converts the preserved setting text into the compiled rules consumed by `Policy`. */
export function policyLevelsFromPills(pills: PrivacyPills): Levels {
  return {
    local: pills.local.map(parsePill),
    cloud: pills.cloud.map(parsePill),
    none: pills.none.map(parsePill),
  };
}
