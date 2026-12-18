import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { environmentValue } from '../../runtime/process-environment.ts';
import { OWNER_ONLY_DIRECTORY_MODE } from '../file-modes.ts';
import { runSecretProgram } from './secret-program.ts';
import type { SecretProgramRun } from './secret-program.ts';
import type { Secrets, SecurityResult } from './types.ts';

/**
 * Windows: each key in a file that Windows itself encrypts (DPAPI), so only this user on this computer can
 * read it. Windows PowerShell, part of every Windows, does that; the key goes in and out through its pipes.
 */

const POWERSHELL_PATH = ['System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'] as const;
const POWERSHELL_OPTIONS = ['-NoProfile', '-NonInteractive', '-Command'] as const;
const READ_INPUT = "$ErrorActionPreference = 'Stop'; $text = [Console]::In.ReadToEnd().Trim();";
const PROTECT = `${READ_INPUT} ConvertFrom-SecureString (ConvertTo-SecureString $text -AsPlainText -Force)`;
const UNPROTECT = `${READ_INPUT} (New-Object System.Management.Automation.PSCredential 'key', (ConvertTo-SecureString $text)).GetNetworkCredential().Password`;
const TIMEOUT_MS = 20_000;
const SECRET_FILE_MODE = 0o600;

type RunProgram = (run: SecretProgramRun) => Promise<SecurityResult>;

export function createWindowsSecretStore(folder: () => string, run: RunProgram = runSecretProgram): Secrets {
  const fileOf = (name: string): string => join(folder(), `${name}.dpapi`);

  const powershell = async (script: string, input: string): Promise<string | null> => {
    const file = join(environmentValue('SystemRoot') ?? 'C:\\Windows', ...POWERSHELL_PATH);
    const { ok, out } = await run({ file, args: [...POWERSHELL_OPTIONS, script], input, timeoutMs: TIMEOUT_MS });
    const text = out.trim();
    return ok && text !== '' ? text : null;
  };

  const get = async (name: string): Promise<string | null> => {
    const protectedText = await readFile(fileOf(name), 'utf8').catch(() => null);
    return protectedText === null ? null : powershell(UNPROTECT, protectedText);
  };

  const remove = async (name: string): Promise<boolean> =>
    rm(fileOf(name), { force: true }).then(
      () => true,
      () => false,
    );

  return {
    get,
    remove,
    has: async (name) =>
      stat(fileOf(name)).then(
        () => true,
        () => false,
      ),
    set: async (name, value) => {
      const protectedText = await powershell(PROTECT, value);
      if (protectedText === null || protectedText.includes(value)) return false;

      await mkdir(folder(), { recursive: true, mode: OWNER_ONLY_DIRECTORY_MODE });
      await writeFile(fileOf(name), protectedText, { mode: SECRET_FILE_MODE });
      // A key that does not come back the same is of no use later, so it counts as not saved now.
      if ((await get(name)) === value) return true;

      await remove(name);
      return false;
    },
  };
}
