import { parseJsonObject } from '../../shared/json-utils.ts';
import { TERMS_RECORD_FILE, TERMS_RECORD_FORMAT, TERMS_VERSION } from './terms-notice-constants.ts';
import type { TermsAcceptance, TermsRecord, TermsStorage } from './types.ts';

function isAcceptance(value: unknown): value is TermsAcceptance {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as TermsAcceptance).termsVersion === 'string' &&
    typeof (value as TermsAcceptance).acceptedAt === 'string'
  );
}

/** The saved record; an empty one when there is none or it can't be read. */
export async function readTermsRecord(storage: TermsStorage): Promise<TermsRecord> {
  const empty: TermsRecord = { format: TERMS_RECORD_FORMAT, acceptances: [] };
  if (!(await storage.hasItem(TERMS_RECORD_FILE))) return empty;

  const raw = await storage.getItem(TERMS_RECORD_FILE);
  const parsed = typeof raw === 'string' ? parseJsonObject(raw) : null;
  const acceptances = (parsed as Partial<TermsRecord> | null)?.acceptances;
  return Array.isArray(acceptances) ? { ...empty, acceptances: acceptances.filter(isAcceptance) } : empty;
}

export function hasAcceptedCurrentTerms(record: TermsRecord): boolean {
  return record.acceptances.some((acceptance) => acceptance.termsVersion === TERMS_VERSION);
}

/** Adds an acceptance and keeps every earlier one. */
export async function saveTermsAcceptance(storage: TermsStorage, acceptance: TermsAcceptance): Promise<void> {
  const record = await readTermsRecord(storage);
  const updated: TermsRecord = { format: TERMS_RECORD_FORMAT, acceptances: [...record.acceptances, acceptance] };
  await storage.setItem(TERMS_RECORD_FILE, JSON.stringify(updated, null, 2));
}
