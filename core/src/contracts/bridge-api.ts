/** Status shapes the Bridge's HTTP API serves to the panel's settings. */

/** One provider's API key, without the key: whether one is saved, and where to get one. */
export type ApiKeyStatus = {
  id: string;
  label: string;
  keysPage: string;
  set: boolean;
  /** The key is in a plain file, because the system's password store did not work. */
  unencrypted?: boolean;
};

/** Installation IDs are resolved by the bridge on this machine. */
export type ExtraSource = `extra-${string}`;
export type ExtraPrograms = Partial<
  Record<ExtraSource, { path: string; label: string; version?: string; appVersion?: string }>
>;
export type CodexSource = 'extension' | 'cli' | ExtraSource;

/**
 * One usable `codex` program. `version` is the bundled CLI or extension version. `configured`:
 * the CLI path came from config.json's codexBin, a deliberate choice that wins until you pick.
 */
export type CodexInstallation = {
  path: string;
  label?: string;
  id?: ExtraSource;
  version?: string;
  appVersion?: string;
  configured?: boolean;
};

export type CodexLocations = ExtraPrograms & { extension: CodexInstallation | null; cli: CodexInstallation | null };

/** What the panel shows: what was found, which one is used, and how to get the CLI. */
export type CodexLogin = 'chatgpt' | 'api-key' | 'signed-out' | 'unknown';

export type CodexStatus = ExtraPrograms & {
  login?: CodexLogin;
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

export type ClaudeSource = 'desktop' | 'cli' | ExtraSource;
export type ClaudeInstallation = { path: string; version?: string };
export type ClaudeStatus = ExtraPrograms & {
  source: ClaudeSource;
  desktop: ClaudeInstallation | null;
  cli: ClaudeInstallation | null;
  signedIn: boolean | null;
  plan?: string;
};
