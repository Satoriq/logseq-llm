import { existsSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { environmentValue } from './process-environment.ts';

/** Finds programs the user installed, where each system keeps them. */

export type ProgramPlace = {
  platform: NodeJS.Platform;
  pathVariable: string | undefined;
  home: string;
  /** Replaced in tests. */
  exists?: (path: string) => boolean;
};

type CommandLineProgram = 'claude' | 'logseq';

/** Logseq's own command is a batch file on Windows; see `tools/logseq-cli/windows-launcher.ts`. */
const WINDOWS_FILE: Readonly<Record<CommandLineProgram, string>> = { claude: 'claude.exe', logseq: 'logseq.cmd' };

/** The folders of PATH. Relative ones depend on the working directory, so they do not count. */
export function pathDirectories(pathVariable: string | undefined, platform: NodeJS.Platform): string[] {
  const { delimiter, isAbsolute } = platform === 'win32' ? win32 : posix;
  return (pathVariable ?? '').split(delimiter).filter((directory) => isAbsolute(directory));
}

/** Where Claude Code's installer and Logseq itself put their commands. */
export function defaultProgram(
  name: CommandLineProgram,
  { platform, home }: Pick<ProgramPlace, 'platform' | 'home'>,
  localAppData = environmentValue('LOCALAPPDATA'),
): string {
  if (platform !== 'win32') return posix.join(home, '.local', 'bin', name);
  if (name === 'claude') return win32.join(home, '.local', 'bin', WINDOWS_FILE.claude);

  return win32.join(
    localAppData ?? win32.join(home, 'AppData', 'Local'),
    'Microsoft',
    'WindowsApps',
    WINDOWS_FILE.logseq,
  );
}

/**
 * The program's usual place, else the first one on PATH. Not on macOS, where both installers always use the
 * usual place. A path the user wrote into config.json is never replaced.
 */
export function findProgram(name: CommandLineProgram, configured: string, place: ProgramPlace): string {
  const { platform, pathVariable, exists = existsSync } = place;
  if (platform === 'darwin' || configured !== defaultProgram(name, place) || exists(configured)) return configured;

  const { join } = platform === 'win32' ? win32 : posix;
  const file = platform === 'win32' ? WINDOWS_FILE[name] : name;
  const found = pathDirectories(pathVariable, platform)
    // The WindowsApps Claude.exe alias opens the graphical app, not Claude Code.
    .filter((directory) => platform !== 'win32' || name !== 'claude' || !/[\\/]WindowsApps[\\/]*$/iu.test(directory))
    .map((directory) => join(directory, file))
    .find(exists);
  return found ?? configured;
}
