import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasAcceptedCurrentTerms, readTermsRecord, saveTermsAcceptance } from '../src/app/terms-notice/terms-record.ts';
import { TERMS_RECORD_FILE, TERMS_VERSION } from '../src/app/terms-notice/terms-notice-constants.ts';
import type { TermsAcceptance, TermsStorage } from '../src/app/terms-notice/types.ts';

function memoryStorage(initial?: string): TermsStorage & { files: Map<string, string> } {
  const files = new Map<string, string>(initial === undefined ? [] : [[TERMS_RECORD_FILE, initial]]);
  return {
    files,
    getItem: async (key) => files.get(key),
    setItem: async (key, value) => void files.set(key, value),
    hasItem: async (key) => files.has(key),
  };
}

function acceptance(termsVersion: string): TermsAcceptance {
  return {
    termsVersion,
    noticeText: 'notice',
    disclaimerUrl: 'https://example.invalid/#disclaimer',
    acceptedAt: '2026-12-18T10:00:00.000Z',
    timeZone: 'UTC',
    pluginVersion: '0.1.0',
    panelVersion: '0.30.0',
    logseqVersion: null,
    platform: 'test',
  };
}

test('no record means the terms were not accepted', async () => {
  assert.equal(hasAcceptedCurrentTerms(await readTermsRecord(memoryStorage())), false);
});

test('an unreadable record counts as none', async () => {
  assert.equal(hasAcceptedCurrentTerms(await readTermsRecord(memoryStorage('not json'))), false);
});

test('an acceptance of the current terms is saved and counts', async () => {
  const storage = memoryStorage();
  await saveTermsAcceptance(storage, acceptance(TERMS_VERSION));
  const record = await readTermsRecord(storage);
  assert.equal(hasAcceptedCurrentTerms(record), true);
  assert.equal(record.acceptances[0]?.acceptedAt, '2026-12-18T10:00:00.000Z');
});

test('older acceptances stay, but only the current version counts', async () => {
  const storage = memoryStorage();
  await saveTermsAcceptance(storage, acceptance('2000-01-01'));
  assert.equal(hasAcceptedCurrentTerms(await readTermsRecord(storage)), false);
  await saveTermsAcceptance(storage, acceptance(TERMS_VERSION));
  const record = await readTermsRecord(storage);
  assert.deepEqual(
    record.acceptances.map((entry) => entry.termsVersion),
    ['2000-01-01', TERMS_VERSION],
  );
});
