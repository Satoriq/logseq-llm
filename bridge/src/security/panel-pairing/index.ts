import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import type { Stats } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  isPairingSecret,
  PAIRING_LIFETIME_MS,
  PAIRING_REQUEST_FILE_NAME,
  parsePairingRequest,
} from '../../../../core/src/contracts/bridge-pairing.ts';
import type { PairingRequest } from '../../../../core/src/contracts/bridge-pairing.ts';
import { toBytes } from '../../../../core/src/shared/units.ts';
import { isWritableByEveryone, isWritableByOthers } from '../file-modes.ts';
import { tokenEquals } from '../token-authentication/index.ts';

const MAX_REQUEST_FILE_BYTES = toBytes({ kibibytes: 1 });
/** Never follows a link, and never waits on a pipe put in the file's place. Windows has neither flag. */
const SAFE_READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/** Beside this Bridge's own code: whoever can write there could already replace the Bridge. */
export const PAIRING_REQUEST_FILE = fileURLToPath(new URL(`../../../${PAIRING_REQUEST_FILE_NAME}`, import.meta.url));

export type PanelPairing = {
  /** True once for the secret whose hash the panel left; the request is used up before this returns. */
  claim: (secret: unknown) => Promise<boolean>;
};

export type PanelPairingOptions = { file: string; now?: () => number; userId?: number | undefined };

/**
 * Many Linux systems give each user a group of their own with the same number, and let that group write every
 * new file. There it is nobody else.
 */
function isWritableByAnother({ mode, uid, gid }: Stats): boolean {
  return gid === uid ? isWritableByEveryone(mode) : isWritableByOthers(mode);
}

function isTrustworthy(stats: Stats, now: number, userId: number | undefined): boolean {
  const isOwn = userId === undefined || (stats.uid === userId && !isWritableByAnother(stats));
  const isFresh = Math.abs(now - stats.mtimeMs) <= PAIRING_LIFETIME_MS;
  return stats.isFile() && stats.size <= MAX_REQUEST_FILE_BYTES && isOwn && isFresh;
}

async function readPairingRequest({
  file,
  now = Date.now,
  userId,
}: PanelPairingOptions): Promise<PairingRequest | null> {
  const handle = await open(file, SAFE_READ_FLAGS).catch(() => null);
  if (!handle) return null;

  try {
    // Checked on the open file, so it cannot be swapped between the check and the read.
    if (!isTrustworthy(await handle.stat(), now(), userId)) return null;

    return parsePairingRequest(JSON.parse(await handle.readFile('utf8')));
  } catch {
    // A torn or foreign file is no request.
    return null;
  } finally {
    await handle.close();
  }
}

/** A wrong guess leaves the request in place, so another program cannot cancel your pairing. */
async function claimRequest(options: PanelPairingOptions, secret: unknown): Promise<boolean> {
  if (!isPairingSecret(secret)) return false;

  const request = await readPairingRequest(options);
  const secretSha256 = createHash('sha256').update(secret, 'utf8').digest('hex');
  if (!request || !tokenEquals(secretSha256, request.secretSha256)) return false;

  return unlink(options.file).then(
    () => true,
    () => false,
  );
}

/**
 * One claim at a time, so a request never pairs twice. Deleting the file does not settle that by itself: macOS
 * can report success to several callers that delete the same file at once.
 */
export function createPanelPairing(options: PanelPairingOptions): PanelPairing {
  let previous: Promise<boolean> = Promise.resolve(false);

  return {
    claim: (secret) => {
      const claimAfterPrevious = async (): Promise<boolean> => claimRequest(options, secret);
      const current = previous.then(claimAfterPrevious, claimAfterPrevious);
      previous = current;
      return current;
    },
  };
}
