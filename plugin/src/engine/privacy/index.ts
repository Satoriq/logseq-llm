/**
 * Browser-safe privacy decisions shared with the Companion. This is not wired
 * to a graph tool or chat yet; that later layer must supply normalized nodes
 * and settings-derived rules explicitly.
 */
export { RuleError, parsePill, parseRule, parseRules } from '../../../../core/src/policy/privacy-rules.ts';
export type { Rule } from '../../../../core/src/policy/privacy-rules.ts';
export {
  ACCESS_PROPERTY,
  isNoLessRestrictive,
  Policy,
  PRIVATE_TAG,
  stricterVisibility,
  visibleTo,
} from '../../../../core/src/policy/privacy-policy.ts';
export type {
  Levels,
  Locality,
  PolicyOptions,
  Subject,
  TagWrite,
  Verdict,
  Visibility,
} from '../../../../core/src/policy/privacy-policy.ts';
export {
  defaultPrivacyPills,
  normalizePrivacyPills,
  policyLevelsFromPills,
} from '../../../../core/src/policy/privacy-levels.ts';
export type { PrivacyPills } from '../../../../core/src/policy/privacy-levels.ts';
export { HIDDEN_MARK, redactRefs } from '../../../../core/src/policy/privacy-redaction.ts';
