import type { Ref } from '../graph/graph-entities.ts';
import { escapeRegularExpression } from '../shared/string-utils.ts';

const ANY_WHITESPACE = /\s/;

export const HIDDEN_MARK = '[hidden]';

/**
 * Replaces only declared links to hidden graph entities inside rendered note
 * text. Matching is case-insensitive for titles; ordinary words are untouched.
 */
export function redactRefs(text: string, hiddenRefs: readonly Ref[]): { text: string; count: number } {
  let redactedText = text;
  let redactionCount = 0;

  const replaceHiddenReference = (pattern: RegExp): void => {
    redactedText = redactedText.replace(pattern, () => {
      redactionCount += 1;
      return HIDDEN_MARK;
    });
  };

  for (const hiddenReference of hiddenRefs) {
    if (hiddenReference.uuid) {
      const escapedUuid = escapeRegularExpression(hiddenReference.uuid);
      replaceHiddenReference(new RegExp(`\\[\\[${escapedUuid}\\]\\]`, 'gi'));
      replaceHiddenReference(new RegExp(`\\(\\(${escapedUuid}\\)\\)`, 'gi'));
    }

    if (hiddenReference.title !== '') {
      const escapedTitle = escapeRegularExpression(hiddenReference.title);
      replaceHiddenReference(new RegExp(`#?\\[\\[${escapedTitle}\\]\\]`, 'gi'));

      if (!ANY_WHITESPACE.test(hiddenReference.title)) {
        replaceHiddenReference(new RegExp(`#${escapedTitle}(?![\\w/-])`, 'gi'));
      }
    }
  }

  return { text: redactedText, count: redactionCount };
}
