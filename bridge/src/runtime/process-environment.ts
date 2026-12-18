/**
 * What programs need from each system to start at all: Windows ones look up their own folders in these, and
 * Linux ones may keep their login in an XDG folder. None of them is a secret.
 */
const SYSTEM_ENVIRONMENT_KEYS: Readonly<Partial<Record<NodeJS.Platform, readonly string[]>>> = {
  linux: ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_RUNTIME_DIR'],
  win32: [
    'SystemRoot',
    'SystemDrive',
    'windir',
    'ComSpec',
    'PATHEXT',
    'USERPROFILE',
    'USERNAME',
    'HOMEDRIVE',
    'HOMEPATH',
    'APPDATA',
    'LOCALAPPDATA',
    'ProgramData',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'PROCESSOR_ARCHITECTURE',
    'TEMP',
    'TMP',
    // Claude Code on Windows runs its tools in Git's Bash, which can be installed anywhere.
    'CLAUDE_CODE_GIT_BASH_PATH',
  ],
};

/** A variable that is set to something; an empty one counts as not set, as the XDG rules say. */
export function environmentValue(name: string, environment: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = environment[name];
  return value === '' ? undefined : value;
}

/** Copies only explicit environment keys into a child process, optionally with fixed additions. */
export function createLimitedProcessEnvironment(
  environmentKeys: readonly string[],
  fixedValues: NodeJS.ProcessEnv = {},
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const childEnvironment: NodeJS.ProcessEnv = { ...fixedValues };

  for (const environmentKey of [...environmentKeys, ...(SYSTEM_ENVIRONMENT_KEYS[platform] ?? [])]) {
    const value = process.env[environmentKey];
    if (value !== undefined) childEnvironment[environmentKey] = value;
  }

  return childEnvironment;
}
