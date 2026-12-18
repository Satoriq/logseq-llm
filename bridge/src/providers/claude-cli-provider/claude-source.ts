import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type {
  ExtraPrograms,
  ClaudeSource,
  ClaudeStatus,
  ClaudeInstallation,
} from '../../../../core/src/contracts/bridge-api.ts';
import { additionalPrograms, compareVersionsDescending, isSafeProgram, isExtraSource } from '../installed-programs.ts';
import { createClaudeProcessEnvironment } from './toolless-claude.ts';

type Place = { home: string; platform: NodeJS.Platform; env: NodeJS.ProcessEnv };
type Programs = ExtraPrograms & { cli: string; desktop: string | null };

function runtimeFolders({ home, platform, env }: Place): string[] {
  const root = (value: string | undefined, fallback: string) =>
    value && isAbsolute(value) ? value : join(home, fallback);
  if (platform === 'linux') return [join(root(env.XDG_CONFIG_HOME, '.config'), 'Claude')];
  if (platform === 'darwin') return [join(home, 'Library/Application Support/Claude')];
  if (platform === 'win32')
    return [
      join(root(env.APPDATA, 'AppData/Roaming'), 'Claude'),
      join(root(env.LOCALAPPDATA, 'AppData/Local'), 'Packages/Claude_pzs8sxrjxfjjc/LocalCache/Roaming/Claude'),
    ];
  return [];
}

async function versionedPrograms(folder: string, platform: NodeJS.Platform) {
  const root = join(folder, 'claude-code');
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const candidates: { version: string; path: string }[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^\d+\.\d+\.\d+$/u.test(entry.name)) continue;
    const directory = join(root, entry.name);
    if (platform === 'darwin') {
      const builds = await readdir(directory, { withFileTypes: true }).catch(() => []);
      for (const build of builds) {
        if (build.isDirectory() && /^[a-f0-9]{12}$/iu.test(build.name)) {
          candidates.push({
            version: entry.name,
            path: join(directory, build.name, 'claude.app/Contents/MacOS/claude'),
          });
        }
      }
    } else {
      candidates.push({ version: entry.name, path: join(directory, platform === 'win32' ? 'claude.exe' : 'claude') });
    }
  }
  return candidates;
}

export async function claudePrograms(
  cli: string,
  place: Place = { home: homedir(), platform: process.platform, env: process.env },
): Promise<Programs> {
  const primary = await desktopProgram(cli, place);
  const extras = await additionalPrograms('claude', { ...place, arch: process.arch }, [primary.desktop, cli]);
  return { ...primary, ...extras };
}

async function desktopProgram(cli: string, place: Place) {
  const folders = runtimeFolders(place);
  if (place.platform === 'darwin' && folders[0]) {
    const fixed = join(folders[0], 'claude-code-fixed/a/claude.app/Contents/MacOS/claude');
    if (await isSafeProgram(fixed)) return { cli, desktop: fixed };
  }
  const lists = await Promise.all(folders.map((folder) => versionedPrograms(folder, place.platform)));
  for (const candidate of lists.flat().sort((a, b) => compareVersionsDescending(a.version, b.version))) {
    if (await isSafeProgram(candidate.path)) return { cli, desktop: candidate.path };
  }
  return { cli, desktop: null };
}

export function chooseClaude(programs: Programs, picked: ClaudeSource | null, home = homedir()): ClaudeSource {
  if (picked) return picked;
  const standard = ['claude', 'claude.exe'].some((name) => programs.cli === join(home, '.local', 'bin', name));
  return programs.desktop && standard ? 'desktop' : 'cli';
}

export async function selectedClaude(cli: string, picked: ClaudeSource | null): Promise<string> {
  if (picked === 'cli') return cli;
  const programs = await claudePrograms(cli);
  const selected = chooseClaude(programs, picked);
  if (selected === 'cli') return cli;
  if (isExtraSource(selected)) {
    const option = programs[selected];
    if (!option) throw new Error('Selected Claude installation is unavailable. Choose another source in Engine.');
    return option.path;
  }
  if (!programs.desktop) throw new Error('Claude Desktop CLI unavailable. Select Standalone CLI in Engine.');
  return programs.desktop;
}

// A signed-out CLI may exit nonzero with a valid JSON status. Never forward raw account data.
function query(path: string, cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      path,
      args,
      { cwd, env: createClaudeProcessEnvironment(), timeout: 5000, maxBuffer: 65536, windowsHide: true },
      (_, stdout) => resolve(stdout.trim()),
    );
  });
}

async function installation(path: string | null, cwd: string): Promise<ClaudeInstallation | null> {
  if (!path || !(await isSafeProgram(path))) return null;
  const version = (await query(path, cwd, ['--version'])).match(/^(\d+\.\d+\.\d+[\w.-]*)/u)?.[1];
  return version ? { path, version } : { path };
}

export async function claudeStatus(
  programs: Programs,
  picked: ClaudeSource | null,
  cwd: string,
): Promise<ClaudeStatus> {
  const source = chooseClaude(programs, picked);
  const [desktop, cli] = await Promise.all([installation(programs.desktop, cwd), installation(programs.cli, cwd)]);
  const status: ClaudeStatus = { desktop, cli, source, signedIn: null };
  for (const key of Object.keys(programs).filter(isExtraSource)) {
    const option = programs[key];
    if (option) status[key] = option;
  }
  const active = status[source];
  if (!active) return status;
  const output = await query(active.path, cwd, ['auth', 'status', '--json']);
  try {
    const result = JSON.parse(output);
    if (typeof result?.loggedIn === 'boolean') status.signedIn = result.loggedIn;
    if (
      status.signedIn &&
      typeof result.subscriptionType === 'string' &&
      /^[a-z]{1,24}$/iu.test(result.subscriptionType)
    ) {
      status.plan = result.subscriptionType;
    }
  } catch {
    // Older releases can lack the JSON command. Leave the status unknown.
  }
  return status;
}
