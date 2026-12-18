import { readFile } from 'node:fs/promises';
import { RUN_AS_NODE_VARIABLE } from '../../runtime/logseq-runtime.ts';

/**
 * On Windows Logseq installs its command as a batch file, which only a shell can run; a shell would read
 * characters of our arguments as commands. So this takes the program and its fixed arguments out of the file
 * Logseq wrote, and the Bridge starts that program directly.
 */

const BATCH_FILE = /\.(?:cmd|bat)$/i;
const MANAGED_MARK = 'logseq-cli-managed';
/** `"C:\…\Logseq.exe" -e "<script>" -- %*` */
const PROGRAM_LINE = /^"([^"\r\n]+)" -e "([^"\r\n]+)" -- %\*\r?$/m;
const ESCAPED_PERCENT = /%%/g;

export type CliProgram = { file: string; fixedArguments: string[]; environment: NodeJS.ProcessEnv };

export function parseWindowsLauncher(text: string): CliProgram | null {
  const [, program, script] = PROGRAM_LINE.exec(text) ?? [];
  if (!text.includes(MANAGED_MARK) || program === undefined || script === undefined) return null;

  return {
    file: program.replace(ESCAPED_PERCENT, '%'),
    fixedArguments: ['-e', script.replace(ESCAPED_PERCENT, '%'), '--'],
    environment: { [RUN_AS_NODE_VARIABLE]: '1' },
  };
}

/** Null for a batch file that is not Logseq's own, or is gone. */
export async function resolveCliProgram(bin: string): Promise<CliProgram | null> {
  if (!BATCH_FILE.test(bin)) return { file: bin, fixedArguments: [], environment: {} };

  return parseWindowsLauncher(await readFile(bin, 'utf8').catch(() => ''));
}
