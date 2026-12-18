import type { AgentControlStatus } from '../login-agent/types.ts';

export type ServicePlatform = 'linux' | 'win32';

/** How the Bridge starts at login; `none` when nothing could be registered and it only runs until logout. */
export type Registration = 'systemd' | 'autostart' | 'startup' | 'none';

/** What every file that starts the Bridge has to say. */
export type ServiceProgram = {
  node: string;
  script: string;
  /** Set for the Bridge, and nothing secret: these files are plain text. */
  environment: Readonly<Record<string, string>>;
};

export type CommandResult = { ok: boolean; out: string };

export type ServiceDeps = ServiceProgram & {
  platform: ServicePlatform;
  home: string;
  /** `~/.config` on Linux, `%APPDATA%` on Windows. */
  configFolder: string;
  logFile: string;
  port: number;
  /** This process was started by one of those files. */
  isService: boolean;
  systemctl: (args: string[]) => Promise<CommandResult>;
  /** Starts a Bridge that outlives this process and waits for the port if the old one still holds it. */
  launch: () => Promise<void>;
  /** Asks the running Bridge to stop, with this user's own token. */
  stopRunning: () => Promise<void>;
  /** Ends this Bridge the way Ctrl-C does. */
  stopSelf: () => void;
  health: () => Promise<boolean>;
  sleep: (milliseconds: number) => Promise<void>;
  out: (line: string) => void;
};

export type ServiceStatus = AgentControlStatus;
