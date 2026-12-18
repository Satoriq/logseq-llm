/** Where the Logseq + Mic launcher ended up in the Dock: in Logseq's place, at the end, already there, or untouched. */
export type DockChange = 'replaced' | 'added' | 'already' | 'skipped';

export type MicrophoneLauncherResult = {
  dock: DockChange;
  /** The launcher app the script built. */
  app: string;
};

/** Safe facts the panel may show: whether this Bridge can build the launcher, and whether it exists. */
export type MicrophoneLauncherStatus = {
  supported: boolean;
  installed: boolean;
};

export type ScriptRun = { ok: boolean; stdout: string; stderr: string };

export type MicrophoneLauncherDeps = {
  platform: string;
  home: string;
  /** The script shipped with this Bridge. */
  script: string;
  exists: (path: string) => Promise<boolean>;
  /** Runs bash with fixed arguments, never through a shell, in exactly this environment. */
  runBash: (args: string[], environment: Record<string, string>) => Promise<ScriptRun>;
};

/** The panel can ask for exactly one fixed action: build the launcher and put it in the Dock. */
export type MicrophoneLauncherControl = {
  status: () => Promise<MicrophoneLauncherStatus>;
  install: () => Promise<MicrophoneLauncherResult>;
};
