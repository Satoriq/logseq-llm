import { isRecord } from '../shared/guards.ts';
import { toMilliseconds } from '../shared/units.ts';

/**
 * How the panel gets its Bridge token without anyone pasting it.
 *
 * The panel makes a one-time secret, writes only its SHA-256 next to the Bridge's own code, and sends the
 * secret to the Bridge. Reading that file gives nothing away. Writing it proves the sender can change the
 * Bridge's code anyway, so pairing grants nothing that folder access does not already give.
 */
export const PAIRING_REQUEST_FILE_NAME = 'pairing-request.json';
export const PAIRING_PATH = '/v1/pair';
/** Long enough for setup to download Node first. */
export const PAIRING_LIFETIME_MS = toMilliseconds({ minutes: 10 });

const SHA256_HEX = /^[0-9a-f]{64}$/;
const PAIRING_SECRET = /^[A-Za-z0-9_-]{43}$/;

export type PairingRequest = { secretSha256: string };

/** 32 random bytes in base64url, which is always 43 characters. */
export function isPairingSecret(value: unknown): value is string {
  return typeof value === 'string' && PAIRING_SECRET.test(value);
}

export function parsePairingRequest(value: unknown): PairingRequest | null {
  if (!isRecord(value) || typeof value.secretSha256 !== 'string') return null;

  return SHA256_HEX.test(value.secretSha256) ? { secretSha256: value.secretSha256 } : null;
}
