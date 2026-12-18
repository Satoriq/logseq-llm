import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute } from 'node:path';
import { autostartEntry, linuxServicePaths, SYSTEMD_UNIT, systemdUnit } from './linux-service-files.ts';
import type { Registration, ServiceDeps } from './types.ts';
import { startupScript, windowsServicePath } from './windows-service-files.ts';

/** Writes and removes the one file that starts the Bridge at login. Never needs an administrator. */

const UNSAFE_CHARACTER = /[\n\r\0]/;
const SERVICE_FILE_MODE = 0o600;

async function fileExists(file: string): Promise<boolean> {
  return stat(file).then(
    () => true,
    () => false,
  );
}

async function writeServiceFile(file: string, content: string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content, { mode: SERVICE_FILE_MODE });
}

function checkProgram({ node, script, environment, logFile }: ServiceDeps): void {
  const unusablePath = [node, script, logFile].find((path) => !isAbsolute(path) || UNSAFE_CHARACTER.test(path));
  if (unusablePath !== undefined) throw new Error(`not a usable absolute path: ${unusablePath}`);

  const unusableName = Object.keys(environment).find((name) => UNSAFE_CHARACTER.test(environment[name] ?? ''));
  if (unusableName !== undefined) throw new Error(`${unusableName} has a line break in it`);
}

async function removeSystemdUnit(dependencies: ServiceDeps): Promise<void> {
  const { unit } = linuxServicePaths(dependencies.configFolder);
  if (!(await fileExists(unit))) return;

  await dependencies.systemctl(['disable', SYSTEMD_UNIT]);
  await rm(unit, { force: true });
  await dependencies.systemctl(['daemon-reload']);
}

async function registerSystemd(dependencies: ServiceDeps): Promise<boolean> {
  const { unit, autostart } = linuxServicePaths(dependencies.configFolder);

  try {
    await writeServiceFile(unit, systemdUnit(dependencies));
  } catch {
    return false;
  }

  for (const command of [['daemon-reload'], ['enable', SYSTEMD_UNIT]]) {
    if (!(await dependencies.systemctl(command)).ok) {
      await removeSystemdUnit(dependencies);
      return false;
    }
  }

  await rm(autostart, { force: true });
  return true;
}

/** For a desktop without a working `systemctl --user`, and where the unit turned out not to run. */
export async function registerAutostart(dependencies: ServiceDeps): Promise<Registration> {
  await removeSystemdUnit(dependencies);
  await writeServiceFile(linuxServicePaths(dependencies.configFolder).autostart, autostartEntry(dependencies));
  return 'autostart';
}

async function registerStartup(dependencies: ServiceDeps): Promise<Registration> {
  const content = startupScript(dependencies, dependencies.home);
  await writeServiceFile(windowsServicePath(dependencies.configFolder), content);
  return 'startup';
}

/** A folder that cannot be written is reported, not fatal: the Bridge can still run until you log out. */
export async function register(dependencies: ServiceDeps): Promise<Registration> {
  checkProgram(dependencies);

  try {
    if (dependencies.platform === 'win32') return await registerStartup(dependencies);

    return (await registerSystemd(dependencies)) ? 'systemd' : await registerAutostart(dependencies);
  } catch (error) {
    dependencies.out(`agent: could not set up the start at login: ${(error as Error).message}`);
    return 'none';
  }
}

export async function unregister(dependencies: ServiceDeps): Promise<void> {
  if (dependencies.platform === 'win32') {
    await rm(windowsServicePath(dependencies.configFolder), { force: true });
    return;
  }

  await removeSystemdUnit(dependencies);
  await rm(linuxServicePaths(dependencies.configFolder).autostart, { force: true });
}

export async function currentRegistration({ platform, configFolder }: ServiceDeps): Promise<Registration> {
  if (platform === 'win32') return (await fileExists(windowsServicePath(configFolder))) ? 'startup' : 'none';

  const { unit, autostart } = linuxServicePaths(configFolder);
  if (await fileExists(unit)) return 'systemd';

  return (await fileExists(autostart)) ? 'autostart' : 'none';
}
