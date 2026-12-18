export type {
  CodexInstallation,
  CodexLocations,
  CodexSource,
  CodexStatus,
} from '../../../../core/src/contracts/bridge-api.ts';

export type LocateCodexOptions = {
  home: string;
  /** The bridge's PATH (the login agent's, or your Terminal's). */
  pathVariable: string | undefined;
  /** process.arch: picks the extension build for this computer. */
  arch: string;
  platform?: NodeJS.Platform;
  /** config.json's codexBin: an absolute path outside the extension counts as the standalone CLI. */
  configuredBin?: string;
  /** Tests point this at a fake home; Homebrew's and /usr/local's bin folders by default. */
  systemBinDirectories?: readonly string[];
};
