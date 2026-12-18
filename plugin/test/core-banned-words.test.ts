import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  BannedWordError,
  cleanBannedWords,
  compileBannedTerms,
  joinTextUnits,
  matchedTerms,
  parseBannedTerm,
  REMOVED_MARK,
  removedUnit,
  splitTextUnits,
  unitKey,
} from '../src/engine/content-review/index.ts';

test('plugin engine shares the Companion banned-word grammar without a Bridge runtime', () => {
  const terms = compileBannedTerms(cleanBannedWords([' bank ', 'BANK', 'паспорт', '/card\\s+pin/']));
  assert.deepEqual(
    terms.map((term) => term.source),
    ['bank', 'паспорт', '/card\\s+pin/'],
  );
  assert.deepEqual(matchedTerms('My BANK account; Паспорт and card   pin are here.', terms), [
    'bank',
    'паспорт',
    '/card\\s+pin/',
  ]);
  assert.deepEqual(matchedTerms('bankruptcy is not a whole-word match', [parseBannedTerm('bank')]), []);
  assert.throws(() => cleanBannedWords(['bad\nentry']), BannedWordError);
});

test('plugin engine shares rendered-unit splitting and removal markers without making a review decision', () => {
  const units = splitTextUnits(
    ['Page "Budget"', '- Accounts', '  - Card', '    pin:: 1234', '[1] Retrieved source', 'Block: bank'].join('\n'),
  );
  assert.deepEqual(
    units.map((unit) => unit.lines),
    [['Page "Budget"'], ['- Accounts'], ['  - Card', '    pin:: 1234'], ['[1] Retrieved source', 'Block: bank']],
  );
  assert.equal(unitKey(units[2] as NonNullable<(typeof units)[number]>), 'Card pin:: 1234');
  assert.equal(joinTextUnits([removedUnit(units[2] as NonNullable<(typeof units)[number]>)]), `  - ${REMOVED_MARK}`);
});
