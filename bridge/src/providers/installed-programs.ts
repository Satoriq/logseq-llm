import { createHash } from 'node:crypto';
import { readdir, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { pathDirectories } from '../runtime/program-lookup.ts';
import type { ExtraSource, ExtraPrograms } from '../../../core/src/contracts/bridge-api.ts';
import { HAS_FILE_MODES, isExecutable, isWritableByOthers } from '../security/file-modes.ts';

type Provider = 'claude' | 'codex';
type Candidate = { path: string; label: string; key?: string; version?: string };
export type SearchPlace = {
  home: string;
  platform: NodeJS.Platform;
  arch: string;
  env: NodeJS.ProcessEnv;
  systemBinDirectories?: readonly string[];
};

export function isExtraSource(value: unknown): value is ExtraSource {
  return typeof value === 'string' && /^extra-[a-f0-9]{20}$/u.test(value);
}

const editors = {
  '.vscode': 'VS Code',
  '.vscode-insiders': 'VS Code Insiders',
  '.vscode-oss': 'Code OSS',
  '.vscode-server': 'VS Code Server',
  '.vscode-server-insiders': 'VS Code Server Insiders',
  '.cursor': 'Cursor',
  '.cursor-server': 'Cursor Server',
  '.windsurf': 'Windsurf',
  '.vscode-oss-dev': 'Code OSS Dev',
  '.vscodium': 'VSCodium',
  '.antigravity': 'Antigravity',
};

async function entries(dir: string) {
  return readdir(dir).catch(() => []);
}

async function editorPrograms(name: Provider, { home, platform, arch }: SearchPlace): Promise<Candidate[]> {
  const exe = platform === 'win32' ? name + '.exe' : name;
  const os = platform === 'darwin' ? 'macos' : platform === 'win32' ? 'windows' : 'linux';
  const cpu = arch === 'x64' ? 'x86_64' : arch === 'arm64' ? 'aarch64' : arch;
  const pattern =
    name === 'claude'
      ? /^anthropic\.claude-code-(\d+(?:\.\d+)+)(?:-([\w-]+))?$/iu
      : /^openai\.chatgpt-(\d+(?:\.\d+)+)(?:-([\w-]+))?$/iu;
  const groups = await Promise.all(
    Object.entries(editors).map(async ([dir, editor]) => {
      const root = join(home, dir, 'extensions');
      const choices: Candidate[] = [];
      for (const folder of await entries(root)) {
        const match = pattern.exec(folder);
        if (!match?.[1] || (match[2] && match[2] !== platform + '-' + arch && match[2] !== 'universal')) continue;
        const base = join(root, folder);
        const path =
          name === 'claude' ? join(base, 'resources/native-binary', exe) : join(base, 'bin', os + '-' + cpu, exe);
        choices.push({ path, version: match[1], label: editor + ' extension', key: 'editor:' + dir });
      }
      return choices.sort((a, b) => compareVersionsDescending(a.version!, b.version!));
    }),
  );
  return groups.flat();
}

async function appPrograms({ home, platform, env, systemBinDirectories }: SearchPlace): Promise<Candidate[]> {
  const options: Candidate[] = [];
  const add = (root: string, label: string, key = root) => {
    const exe = platform === 'win32' ? 'codex.exe' : 'codex';
    for (const dir of ['codex-cli/bin', 'bin', '']) options.push({ path: join(root, dir, exe), label, key });
  };
  if (platform === 'darwin') {
    for (const parent of [join(home, 'Applications'), ...(systemBinDirectories ? [] : ['/Applications'])]) {
      for (const app of ['ChatGPT', 'Codex']) add(join(parent, app + '.app/Contents/Resources'), app + ' app');
    }
  } else if (platform === 'linux') {
    for (const parent of [
      join(home, '.local/opt'),
      ...(systemBinDirectories ? [] : ['/opt', '/usr/lib', '/usr/share']),
    ]) {
      for (const app of ['chatgpt', 'ChatGPT', 'codex', 'Codex', 'codex-desktop'])
        add(join(parent, app, 'resources'), app.toLowerCase() === 'chatgpt' ? 'ChatGPT app' : 'Codex app');
    }
  } else if (platform === 'win32') {
    const local = env.LOCALAPPDATA || join(home, 'AppData/Local');
    const programFiles = env.ProgramFiles || env.PROGRAMFILES;
    for (const parent of [join(local, 'Programs'), programFiles]) {
      if (!parent || !isAbsolute(parent)) continue;
      for (const app of ['ChatGPT', 'Codex']) add(join(parent, app, 'resources'), app + ' app');
    }
    const cache = join(local, 'OpenAI/Codex/bin');
    const builds = await Promise.all(
      (await entries(cache))
        .filter((x) => /^[a-f0-9]{12,64}$/iu.test(x))
        .map(async (id) => {
          const path = join(cache, id, 'codex.exe');
          return { path, time: (await stat(path).catch(() => null))?.mtimeMs ?? 0 };
        }),
    );
    for (const build of builds.sort((a, b) => b.time - a.time))
      options.push({ path: build.path, label: 'Codex app', key: 'codex-cache' });
    if (programFiles && isAbsolute(programFiles)) {
      const store = join(programFiles, 'WindowsApps');
      const packages = (await entries(store)).filter((x) =>
        /^OpenAI\.(Codex|ChatGPT)_[\d.]+_(x64|arm64)__2p2nqsd0c76g0$/iu.test(x),
      );
      for (const pkg of packages.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))) {
        const app = pkg.split('_')[0]!;
        add(join(store, pkg, 'app/resources'), app.slice(7) + ' app (Store)', app);
      }
    }
  }
  return options;
}

async function cliPrograms(
  name: Provider,
  { home, platform, env, systemBinDirectories, arch }: SearchPlace,
): Promise<Candidate[]> {
  const windows = platform === 'win32';
  const bins = new Set([
    ...pathDirectories(env.PATH, platform),
    ...(systemBinDirectories ??
      (windows
        ? []
        : [
            '/opt/homebrew/bin',
            '/usr/local/bin',
            '/usr/bin',
            '/home/linuxbrew/.linuxbrew/bin',
            '/snap/bin',
            '/opt/local/bin',
          ])),
  ]);
  for (const rel of [
    '.local/bin',
    '.npm-global/bin',
    '.volta/bin',
    '.bun/bin',
    '.cargo/bin',
    '.nix-profile/bin',
    '.local/share/pnpm',
    'bin',
    'scoop/shims',
  ])
    bins.add(join(home, rel));
  if (env.VOLTA_HOME) bins.add(join(env.VOLTA_HOME, 'bin'));
  if (env.BUN_INSTALL) bins.add(join(env.BUN_INSTALL, 'bin'));
  if (env.HOMEBREW_PREFIX) bins.add(join(env.HOMEBREW_PREFIX, 'bin'));
  for (const path of [env.PNPM_HOME, env.NPM_CONFIG_PREFIX, env.npm_config_prefix])
    if (path && isAbsolute(path)) bins.add(windows || path === env.PNPM_HOME ? path : join(path, 'bin'));
  const nvm = join(env.NVM_DIR || join(home, '.nvm'), 'versions/node');
  for (const version of await entries(nvm)) if (/^v\d+\.\d+\.\d+$/u.test(version)) bins.add(join(nvm, version, 'bin'));
  if (windows) {
    bins.add(join(env.APPDATA || join(home, 'AppData/Roaming'), 'npm'));
    bins.add(join(env.LOCALAPPDATA || join(home, 'AppData/Local'), 'pnpm'));
    if (env.NVM_SYMLINK) bins.add(env.NVM_SYMLINK);
    if (env.ProgramData) bins.add(join(env.ProgramData, 'chocolatey/bin'));
  }
  const candidates: Candidate[] = [];
  for (const dir of bins) {
    if (!isAbsolute(dir) || /[\\/]extensions[\\/]|[\\/]WindowsApps[\\/]?$/iu.test(dir)) continue;
    candidates.push({ path: join(dir, windows ? name + '.exe' : name), label: 'CLI · ' + dir });
    if (windows) {
      const cpu = arch === 'arm64' ? 'aarch64' : 'x86_64';
      const triple = cpu + '-pc-windows-msvc';
      const modules = join(dir, 'node_modules');
      if (name === 'codex') {
        const root = join(modules, '@openai');
        for (const pkg of ['codex', 'codex-win32-' + arch, 'codex/node_modules/@openai/codex-win32-' + arch])
          candidates.push({ path: join(root, pkg, 'vendor', triple, 'codex/codex.exe'), label: 'npm CLI' });
      } else {
        for (const pkg of [
          'claude-code',
          'claude-code-win32-' + arch,
          'claude-code/node_modules/@anthropic-ai/claude-code-win32-' + arch,
        ])
          candidates.push({ path: join(modules, '@anthropic-ai', pkg, 'claude.exe'), label: 'npm CLI' });
      }
    }
  }
  return candidates;
}

// Only return options from known locations. A saved identifier never becomes an executable path.
export async function additionalPrograms(
  name: Provider,
  place: SearchPlace,
  primary: readonly (string | null)[],
): Promise<ExtraPrograms> {
  const groups = await Promise.all([
    name === 'codex' ? appPrograms(place) : [],
    editorPrograms(name, place),
    cliPrograms(name, place),
  ]);
  const seen = new Set(
    await Promise.all(primary.filter((p): p is string => !!p).map((path) => realpath(path).catch(() => path))),
  );
  const result: ExtraPrograms = {};
  const candidates = groups.flat();
  const resolved = await Promise.all(
    candidates.map(async ({ path }) =>
      isAbsolute(path) && (await isSafeProgram(path)) ? realpath(path).catch(() => null) : null,
    ),
  );
  const keys = new Set<string>();
  candidates.forEach(({ path, label, key = path, version }, i) => {
    const target = resolved[i];
    if (!target || keys.has(key)) return;
    keys.add(key);
    if (seen.has(target)) return;
    seen.add(target);
    const hash = createHash('sha256')
      .update(name + ':' + key)
      .digest('hex')
      .slice(0, 20);
    result[`extra-${hash}`] = { path, label, ...(version ? { version } : {}) };
  });
  return result;
}
/** Highest first. Versions are dot-separated numbers: 26.51120.50957 beats 26.1117.41037. */
export function compareVersionsDescending(first: string, second: string): number {
  const firstParts = first.split('.').map(Number);
  const secondParts = second.split('.').map(Number);

  for (let index = 0; index < Math.max(firstParts.length, secondParts.length); index += 1) {
    const difference = (secondParts[index] ?? 0) - (firstParts[index] ?? 0);
    if (difference !== 0) return difference;
  }

  return 0;
}

/**
 * A program the bridge may start: a regular file (symlinks followed), executable, owned by you
 * or by root, and not writable by others, so another account can't swap what the bridge runs.
 */
export async function isSafeProgram(path: string): Promise<boolean> {
  try {
    const fileStats = await stat(path);
    if (!fileStats.isFile()) return false;
    if (!HAS_FILE_MODES) return true;
    if (!isExecutable(fileStats.mode) || isWritableByOthers(fileStats.mode)) return false;

    const userId = process.getuid?.();
    return userId === undefined || fileStats.uid === userId || fileStats.uid === 0;
  } catch {
    return false;
  }
}
