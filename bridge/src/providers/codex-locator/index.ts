import { readdir, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { CodexInstallation, CodexLocations, CodexSource, CodexStatus, LocateCodexOptions } from './types.ts';

export type { CodexInstallation, CodexLocations, CodexSource, CodexStatus, LocateCodexOptions } from './types.ts';

/**
 * Finds the two kinds of Codex the bridge can run.
 *
 * The ChatGPT extension ships its own `codex` inside a folder named after its version, and an
 * update deletes the old folder, so a path saved in config.json stops working after the next
 * update. The bridge therefore looks for the newest copy each time. It only looks inside the
 * ChatGPT extension's own folders in VS Code and VS Code Insiders; nothing else there is run.
 *
 * The standalone CLI (Homebrew or npm) keeps one path across updates. It is found on PATH and in
 * the usual bin folders, never inside an extension folder.
 */

const EDITOR_FOLDERS = ['.vscode', '.vscode-insiders'] as const;
const EXTENSION_FOLDER = /^openai\.chatgpt-(\d+(?:\.\d+)*)-darwin-(arm64|x64)$/;
const DEFAULT_SYSTEM_BIN_DIRECTORIES = ['/opt/homebrew/bin', '/usr/local/bin'] as const;

export function isCodexSource(value: unknown): value is CodexSource {
  return value === 'extension' || value === 'cli';
}

/** True for anything inside a ChatGPT extension folder: that copy is the extension's, not the CLI. */
export function isInsideChatGptExtension(path: string): boolean {
  return /\/extensions\/openai\.chatgpt-[^/]+\//.test(path);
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
async function isSafeProgram(path: string): Promise<boolean> {
  try {
    const fileStats = await stat(path);
    if (!fileStats.isFile() || (fileStats.mode & 0o111) === 0 || (fileStats.mode & 0o022) !== 0) return false;
    const userId = process.getuid?.();
    return userId === undefined || fileStats.uid === userId || fileStats.uid === 0;
  } catch {
    return false;
  }
}

async function findExtensionCodex(options: LocateCodexOptions): Promise<CodexInstallation | null> {
  const wantedArchitecture = options.arch === 'x64' ? 'x64' : 'arm64';
  const binaryFolder = wantedArchitecture === 'x64' ? 'macos-x86_64' : 'macos-aarch64';
  const candidates: { path: string; version: string }[] = [];
  for (const editorFolder of EDITOR_FOLDERS) {
    const extensionsDirectory = join(options.home, editorFolder, 'extensions');
    let entries: string[];
    try {
      entries = await readdir(extensionsDirectory);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const match = EXTENSION_FOLDER.exec(entry);
      if (!match || match[2] !== wantedArchitecture) continue;
      candidates.push({ path: join(extensionsDirectory, entry, 'bin', binaryFolder, 'codex'), version: match[1] as string });
    }
  }
  candidates.sort((first, second) => compareVersionsDescending(first.version, second.version));
  for (const candidate of candidates) {
    if (await isSafeProgram(candidate.path)) return candidate;
  }
  return null;
}

async function findStandaloneCodex(options: LocateCodexOptions): Promise<CodexInstallation | null> {
  const configured = options.configuredBin;
  if (configured && isAbsolute(configured) && !isInsideChatGptExtension(configured) && (await isSafeProgram(configured))) return { path: configured, configured: true };
  const candidates: string[] = [];
  const directories = [
    ...(options.pathVariable ?? '').split(':'),
    ...(options.systemBinDirectories ?? DEFAULT_SYSTEM_BIN_DIRECTORIES),
    join(options.home, '.local', 'bin'),
    join(options.home, '.npm-global', 'bin'),
  ];
  for (const directory of directories) {
    // Relative PATH entries depend on the working directory; the extension's own bin folder is
    // on the login agent's PATH, but that copy is the extension source, not the CLI.
    if (directory === '' || !isAbsolute(directory) || isInsideChatGptExtension(`${directory}/`)) continue;
    candidates.push(join(directory, 'codex'));
  }
  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (await isSafeProgram(candidate)) return { path: candidate };
  }
  return null;
}

export async function locateCodex(options: LocateCodexOptions): Promise<CodexLocations> {
  const [extension, cli] = await Promise.all([findExtensionCodex(options), findStandaloneCodex(options)]);
  return { extension, cli };
}

/** Homebrew first when it's installed: npm's global folder is often root-owned on a Mac. */
export async function codexInstallCommands(systemBinDirectories: readonly string[] = DEFAULT_SYSTEM_BIN_DIRECTORIES): Promise<string[]> {
  const npm = 'npm install -g @openai/codex';
  const brew = 'brew install --cask codex';
  for (const directory of systemBinDirectories) {
    if (await isSafeProgram(join(directory, 'brew'))) return [brew, npm];
  }
  return [npm, brew];
}

/**
 * The source you picked. Until you pick: a CLI path set in config.json, else the extension when
 * it's there, else a CLI found on PATH.
 */
export function chooseCodex(locations: CodexLocations, picked: CodexSource | null, install: string[]): CodexStatus {
  const source: CodexSource = picked ?? (locations.cli?.configured ? 'cli' : locations.extension ? 'extension' : locations.cli ? 'cli' : 'extension');
  return { source, picked: picked !== null, path: locations[source]?.path ?? null, extension: locations.extension, cli: locations.cli, install };
}
