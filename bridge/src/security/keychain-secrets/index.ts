import { execFile, spawn } from 'node:child_process';
import { join } from 'node:path';
import { dataPaths, defaultDataDir } from '../../configuration/bridge-configuration/index.ts';
import { withPlainFallback } from './plain-files.ts';
import { createSecretServiceStore } from './secret-service.ts';
import type { Secrets, SecurityResult } from './types.ts';
import { createWindowsSecretStore } from './windows-protected-files.ts';

const PRINTABLE_SECRET = /^[\x21-\x7e]{8,512}$/;

export type { Secrets } from './types.ts';

/**
 * API keys live where the system keeps passwords: the macOS Keychain, the keyring on Linux, or a file only
 * this Windows user can decrypt. You add them in the plugin's settings (the panel sends the key to the Bridge,
 * which hands it on through stdin) or yourself in Terminal at a hidden prompt. On Linux and
 * Windows a key goes to a plain file only this user can open when that place does not work, and the panel says
 * so. A key is never in a command's arguments, a log or this repository.
 */

const SECURITY_TIMEOUT_MS = 5_000;

const SERVICE = 'logseq-ai';
const API_KEY_FOLDER = 'api-keys';

function runSecurityCommand(args: string[]): Promise<SecurityResult> {
  return new Promise((resolve) => {
    execFile(
      '/usr/bin/security',
      args,
      { shell: false, timeout: SECURITY_TIMEOUT_MS, encoding: 'utf8' },
      (error, stdout) => {
        resolve({ ok: !error, out: stdout });
      },
    );
  });
}

/** Commands on stdin (`security -i`), so a secret in them never shows in a process listing. */
function securityWithInput(commands: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('/usr/bin/security', ['-i'], { shell: false, stdio: ['pipe', 'ignore', 'ignore'] });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      resolve(false);
    }, SECURITY_TIMEOUT_MS);
    child.once('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.once('close', (exitCode) => {
      clearTimeout(timer);
      resolve(exitCode === 0);
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(commands);
  });
}

/** The names the Bridge uses: a preset's key name. */
const ACCOUNT = /^[a-z0-9-]{1,40}$/;

/** Something you'd paste as an API key: 8–512 visible characters, no spaces or line breaks. */
export function isPlausibleApiKey(value: unknown): value is string {
  return typeof value === 'string' && PRINTABLE_SECRET.test(value);
}

const macosKeychain: Secrets = {
  has: async (name) => (await runSecurityCommand(['find-generic-password', '-s', SERVICE, '-a', name])).ok,
  get: async (name) => {
    const keychainResult = await runSecurityCommand(['find-generic-password', '-s', SERVICE, '-a', name, '-w']);
    const secret = keychainResult.out.trim();
    return keychainResult.ok && secret !== '' ? secret : null;
  },
  set: async (name, value) => {
    // Hex (-X), so no character in a key can change how `security` reads the line.
    return securityWithInput(
      `add-generic-password -U -s ${SERVICE} -a ${name} -X ${Buffer.from(value, 'utf8').toString('hex')}\n`,
    );
  },
  remove: async (name) => (await runSecurityCommand(['delete-generic-password', '-s', SERVICE, '-a', name])).ok,
};

/** A name is part of a command or file name and a key is sent as one line, so both are checked for every store. */
export function withCheckedInput(store: Secrets): Secrets {
  return {
    has: async (name) => ACCOUNT.test(name) && (await store.has(name)),
    get: async (name) => (ACCOUNT.test(name) ? store.get(name) : null),
    set: async (name, value) =>
      ACCOUNT.test(name) && isPlausibleApiKey(value) && (await store.set?.(name, value)) === true,
    remove: async (name) => ACCOUNT.test(name) && (await store.remove?.(name)) === true,
    isUnencrypted: async (name) => ACCOUNT.test(name) && (await store.isUnencrypted?.(name)) === true,
  };
}

function systemStore(): Secrets {
  if (process.platform === 'darwin') return macosKeychain;

  const folder = (): string => join(dataPaths(defaultDataDir()).secrets, API_KEY_FOLDER);
  const store = process.platform === 'win32' ? createWindowsSecretStore(folder) : createSecretServiceStore(SERVICE);
  return withPlainFallback(store, folder);
}

/** Where this system keeps passwords, and what stands in for it. */
export const keychain: Secrets = withCheckedInput(systemStore());

/** Why a key could not be saved or removed, in words for the panel. */
export function secretStoreFailure(action: 'save' | 'remove'): string {
  const store = process.platform === 'darwin' ? 'The Keychain' : 'This computer';
  return `${store} didn't ${action} that key.`;
}

const ADD_KEY_COMMAND: Readonly<Partial<Record<NodeJS.Platform, (name: string) => string>>> = {
  darwin: (name) => `security add-generic-password -U -s ${SERVICE} -a ${name} -w`,
  linux: (name) => `secret-tool store --label="Logseq AI: ${name}" service ${SERVICE} account ${name}`,
};

/** What you run to add or replace a key. It asks for the key at a hidden prompt. */
export function addKeyCommand(name: string): string {
  return ADD_KEY_COMMAND[process.platform]?.(name) ?? '(add it in the plugin settings, under API keys)';
}
