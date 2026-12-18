import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { toBytes } from '../../../../core/src/shared/units.ts';
import type { DoctorCommandResult, DoctorContext } from './types.ts';

const COMMAND_LINE_FLAG = /--[a-zA-Z][a-zA-Z0-9-]*/g;
const COMMAND_TIMEOUT_MS = 20_000;
const MAX_COMMAND_OUTPUT_BYTES = toBytes({ mebibytes: 8 });

export function runCommand(
  binaryPath: string,
  commandArguments: string[],
  timeoutMs = COMMAND_TIMEOUT_MS,
): Promise<DoctorCommandResult> {
  return new Promise((resolve) => {
    execFile(
      binaryPath,
      commandArguments,
      { shell: false, windowsHide: true, timeout: timeoutMs, maxBuffer: MAX_COMMAND_OUTPUT_BYTES, encoding: 'utf8' },
      (error, stdout, stderr) => {
        resolve({ ok: !error, out: stdout, error: error && typeof error.code !== 'number' ? error.message : stderr });
      },
    );
  });
}

/** The options a help text does not list. */
export function missingFlags(helpText: string, needed: readonly string[]): string[] {
  const listed = new Set(helpText.match(COMMAND_LINE_FLAG) ?? []);
  return needed.filter((requiredFlag) => !listed.has(requiredFlag));
}

export async function isExecutable(binaryPath: string): Promise<boolean> {
  try {
    await access(binaryPath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Checks that the installed program still lists every flag the Bridge passes. */
export async function checkFlags(
  { recordCheck }: DoctorContext,
  name: string,
  help: { binaryPath: string; commandArguments: string[]; needed: readonly string[] },
): Promise<void> {
  const helpResult = await runCommand(help.binaryPath, help.commandArguments);
  const missing = missingFlags(helpResult.out, help.needed);
  recordCheck({
    name,
    ok: helpResult.ok && missing.length === 0,
    detail: missing.length === 0 ? 'all needed flags listed' : `not listed: ${missing.join(', ')}`,
  });
}
