import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { CodexInstallation, CodexLocations, CodexSource, CodexStatus, LocateCodexOptions } from './types.ts';
import { additionalPrograms, compareVersionsDescending, isSafeProgram, isExtraSource } from '../installed-programs.ts';
export { compareVersionsDescending, isSafeProgram } from '../installed-programs.ts';

const CHATGPT_EXTENSION_PATH = /[\\/]extensions[\\/]openai\.chatgpt-[^\\/]+[\\/]/;

export type { CodexInstallation, CodexLocations, CodexSource, CodexStatus, LocateCodexOptions } from './types.ts';

const DEFAULT_SYSTEM_BIN_DIRECTORIES = ['/opt/homebrew/bin', '/usr/local/bin'] as const;

export function isCodexSource(value: unknown): value is CodexSource {
  return value === 'extension' || value === 'cli' || isExtraSource(value);
}

/** True for anything inside a ChatGPT extension folder: that copy is the extension's, not the CLI. */
export function isInsideChatGptExtension(path: string): boolean {
  return CHATGPT_EXTENSION_PATH.test(path);
}

async function appVersions(path: string): Promise<Partial<CodexInstallation>> {
  const root = path.match(/^(.+\/ChatGPT\.app\/Contents)\/Resources\/codex-cli\/bin\/codex$/u)?.[1];
  if (!root) return {};

  const metadata = await readFile(join(root, 'Resources/codex-cli/codex-package.json'), 'utf8')
    .then((raw) => JSON.parse(raw)?.version)
    .catch(() => undefined);
  const appVersion =
    process.platform === 'darwin'
      ? await promisify(execFile)(
          '/usr/bin/plutil',
          ['-extract', 'CFBundleShortVersionString', 'raw', join(root, 'Info.plist')],
          { timeout: 1000 },
        )
          .then(({ stdout }) => stdout.trim())
          .catch(() => undefined)
      : undefined;
  return {
    ...(typeof metadata === 'string' && /^[\w.\-]+$/u.test(metadata) ? { version: metadata } : {}),
    ...(appVersion ? { appVersion } : {}),
  };
}

export async function locateCodex(options: LocateCodexOptions): Promise<CodexLocations> {
  const platform = options.platform ?? process.platform;
  const env = { ...(options.systemBinDirectories ? {} : process.env), PATH: options.pathVariable };
  const { configuredBin } = options;
  const configured =
    configuredBin &&
    isAbsolute(configuredBin) &&
    !isInsideChatGptExtension(configuredBin) &&
    (await isSafeProgram(configuredBin))
      ? configuredBin
      : null;
  const extras = await additionalPrograms('codex', { ...options, platform, env }, [configured]);
  const found = Object.values(extras).filter((item) => item !== undefined);
  for (const item of found) if (item.label === 'ChatGPT app') Object.assign(item, await appVersions(item.path));
  const editor = found
    .filter((item) => item.label.endsWith(' extension'))
    .sort((a, b) => compareVersionsDescending(a.version ?? '0', b.version ?? '0'))[0];
  const standalone = found.find((item) => item.label.startsWith('CLI · ') || item.label === 'npm CLI');
  const extension = editor ? { path: editor.path, version: editor.version } : null;
  const cli = configured
    ? { path: configured, configured: true, ...(await appVersions(configured)) }
    : standalone
      ? { path: standalone.path }
      : null;
  return { ...extras, extension, cli };
}

/** Homebrew first when it's installed: npm's global folder is often root-owned on a Mac. */
export async function codexInstallCommands(
  systemBinDirectories: readonly string[] = DEFAULT_SYSTEM_BIN_DIRECTORIES,
  platform: NodeJS.Platform = process.platform,
): Promise<string[]> {
  const npm = 'npm install -g @openai/codex';
  const brew = 'brew install --cask codex';
  if (platform !== 'darwin') return [npm];

  for (const directory of systemBinDirectories) {
    if (await isSafeProgram(join(directory, 'brew'))) return [brew, npm];
  }

  return [npm, brew];
}

function defaultSource({ cli, extension }: CodexLocations): CodexSource {
  if (cli?.configured) return 'cli';

  return cli && !extension ? 'cli' : 'extension';
}

/**
 * The source you picked. Until you pick: a CLI path set in config.json, else the extension when
 * it's there, else a CLI found on PATH.
 */
export function chooseCodex(locations: CodexLocations, picked: CodexSource | null, install: string[]): CodexStatus {
  const choices = { ...locations };
  for (const id of Object.keys(choices).filter(isExtraSource)) {
    const candidate = choices[id];
    if (candidate && (candidate.path === locations.extension?.path || candidate.path === locations.cli?.path)) {
      const slot = candidate.path === locations.extension?.path ? 'extension' : 'cli';
      choices[slot] = { ...choices[slot], ...candidate, id };
      if (picked === id) picked = slot;
      delete choices[id];
    }
  }
  const fallback = Object.keys(choices).find(isExtraSource);
  const source = picked ?? (!locations.cli && !locations.extension && fallback ? fallback : defaultSource(locations));
  return {
    source,
    picked: picked !== null,
    path: locations[source]?.path ?? null,
    ...choices,
    install,
  };
}
