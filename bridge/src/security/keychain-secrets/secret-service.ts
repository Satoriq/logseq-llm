import { runSecretProgram } from './secret-program.ts';
import type { SecretProgramRun } from './secret-program.ts';
import type { Secrets, SecurityResult } from './types.ts';

/** Linux: GNOME Keyring, KWallet and others, through `secret-tool` (package `libsecret-tools` or `libsecret`). */

const SECRET_TOOL = 'secret-tool';
const LOOKUP_TIMEOUT_MS = 5_000;
/** The desktop may ask for the keyring's password first. */
const STORE_TIMEOUT_MS = 60_000;

type RunProgram = (run: SecretProgramRun) => Promise<SecurityResult>;

export function createSecretServiceStore(service: string, run: RunProgram = runSecretProgram): Secrets {
  const attributes = (name: string): string[] => ['service', service, 'account', name];
  const secretTool = (args: string[], timeoutMs: number, input = ''): Promise<SecurityResult> =>
    run({ file: SECRET_TOOL, args, input, timeoutMs });

  const get = async (name: string): Promise<string | null> => {
    const { ok, out } = await secretTool(['lookup', ...attributes(name)], LOOKUP_TIMEOUT_MS);
    const secret = out.trim();
    return ok && secret !== '' ? secret : null;
  };

  return {
    get,
    has: async (name) => (await get(name)) !== null,
    set: async (name, value) =>
      (await secretTool(['store', `--label=Logseq AI: ${name}`, ...attributes(name)], STORE_TIMEOUT_MS, value)).ok,
    remove: async (name) => (await secretTool(['clear', ...attributes(name)], STORE_TIMEOUT_MS)).ok,
  };
}
