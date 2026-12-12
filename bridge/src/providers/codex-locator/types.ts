/** Where the bridge takes Codex from: the copy inside the ChatGPT extension, or a standalone CLI. */
export type CodexSource = 'extension' | 'cli';

/**
 * One usable `codex` program. `version` is the extension's, from its folder name. `configured`:
 * the CLI path came from config.json's codexBin, a deliberate choice that wins until you pick.
 */
export type CodexInstallation = { path: string; version?: string; configured?: boolean };

export type CodexLocations = { extension: CodexInstallation | null; cli: CodexInstallation | null };

/** What the panel shows: what was found, which one is used, and how to get the CLI. */
export type CodexStatus = {
  /** The source in use: the one you picked, or the one found first when you never picked. */
  source: CodexSource;
  /** True once you picked a source; until then the bridge picks for you on every check. */
  picked: boolean;
  /** The program the bridge runs, or null when the chosen source isn't installed. */
  path: string | null;
  extension: CodexInstallation | null;
  cli: CodexInstallation | null;
  /** Commands that install the standalone CLI, best first. Shown, never run. */
  install: string[];
};

export type LocateCodexOptions = {
  home: string;
  /** The bridge's PATH (the login agent's, or your Terminal's). */
  pathVariable: string | undefined;
  /** process.arch: picks the extension build for this Mac. */
  arch: string;
  /** config.json's codexBin: an absolute path outside the extension counts as the standalone CLI. */
  configuredBin?: string;
  /** Tests point this at a fake home; Homebrew's and /usr/local's bin folders by default. */
  systemBinDirectories?: readonly string[];
};
