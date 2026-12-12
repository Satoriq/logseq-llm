import { execFile, spawn } from 'node:child_process';
import type { Secrets, SecurityResult } from './types.ts';

export type { Secrets } from './types.ts';

/**
 * API keys live in the macOS Keychain. You add them in the plugin's settings (the panel sends the
 * key to the Bridge, which hands it to `security` on stdin) or yourself in Terminal at a hidden
 * prompt. Either way a key is never in a file, a command's arguments, a log or this repository.
 */

const SERVICE = 'logseq-ai';

function security(args: string[]): Promise<SecurityResult> {
  return new Promise((resolve) => {
    execFile('/usr/bin/security', args, { shell: false, timeout: 5000, encoding: 'utf8' }, (err, stdout) => {
      resolve({ ok: !err, out: stdout });
    });
  });
}

/** Commands on stdin (`security -i`), so a secret in them never shows in a process listing. */
function securityWithInput(commands: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('/usr/bin/security', ['-i'], { shell: false, stdio: ['pipe', 'ignore', 'ignore'] });
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      resolve(false);
    }, 5000);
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

/** A Keychain account name the Bridge uses: a preset's key name. */
const ACCOUNT = /^[a-z0-9-]{1,40}$/;

/** Something you'd paste as an API key: 8–512 visible characters, no spaces or line breaks. */
export function isPlausibleApiKey(value: unknown): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]{8,512}$/.test(value);
}

export const keychain: Secrets = {
  has: async (name) => (await security(['find-generic-password', '-s', SERVICE, '-a', name])).ok,
  get: async (name) => {
    const keychainResult = await security(['find-generic-password', '-s', SERVICE, '-a', name, '-w']);
    const secret = keychainResult.out.trim();
    return keychainResult.ok && secret !== '' ? secret : null;
  },
  set: async (name, value) => {
    if (!ACCOUNT.test(name) || !isPlausibleApiKey(value)) return false;
    // Hex (-X), so no character in a key can change how `security` reads the line.
    return securityWithInput(`add-generic-password -U -s ${SERVICE} -a ${name} -X ${Buffer.from(value, 'utf8').toString('hex')}\n`);
  },
  remove: async (name) => ACCOUNT.test(name) && (await security(['delete-generic-password', '-s', SERVICE, '-a', name])).ok,
};

/** What you run to add or replace a key. It asks for the key at a hidden prompt. */
export function addKeyCommand(name: string): string {
  return `security add-generic-password -U -s ${SERVICE} -a ${name} -w`;
}
