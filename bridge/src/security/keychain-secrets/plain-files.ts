import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { writeFileAtomic } from '../../configuration/bridge-configuration/index.ts';
import { OWNER_ONLY_DIRECTORY_MODE } from '../file-modes.ts';
import type { Secrets } from './types.ts';

/** Keys as plain text in files only this user can open, beside the Bridge's own token. */
export function createPlainFileStore(folder: () => string): Required<Pick<Secrets, 'has' | 'get' | 'set' | 'remove'>> {
  const fileOf = (name: string): string => join(folder(), `${name}.key`);

  const get = async (name: string): Promise<string | null> => {
    const text = await readFile(fileOf(name), 'utf8').catch(() => '');
    return text.trim() || null;
  };

  const succeeds = (work: Promise<unknown>): Promise<boolean> =>
    work.then(
      () => true,
      () => false,
    );

  return {
    get,
    has: async (name) => (await get(name)) !== null,
    set: async (name, value) =>
      succeeds(
        mkdir(folder(), { recursive: true, mode: OWNER_ONLY_DIRECTORY_MODE }).then(async () =>
          writeFileAtomic(fileOf(name), `${value}\n`),
        ),
      ),
    remove: async (name) => succeeds(rm(fileOf(name), { force: true })),
  };
}

/**
 * The system's password store, and a plain file where that does not work, such as a Linux without
 * `secret-tool`. A key is in one of the two: a plain file is always the newest save, so it is read first, and
 * it goes as soon as the password store takes a key.
 */
export function withPlainFallback(store: Secrets, folder: () => string): Secrets {
  const plain = createPlainFileStore(folder);

  return {
    has: async (name) => (await plain.has(name)) || (await store.has(name)),
    get: async (name) => (await plain.get(name)) ?? (await store.get(name)),
    set: async (name, value) =>
      (await store.set?.(name, value)) === true ? plain.remove(name) : plain.set(name, value),
    remove: async (name) => {
      const isPlainGone = await plain.remove(name);
      const isStoredGone = !(await store.has(name)) || (await store.remove?.(name)) === true;
      return isPlainGone && isStoredGone;
    },
    isUnencrypted: async (name) => plain.has(name),
  };
}
