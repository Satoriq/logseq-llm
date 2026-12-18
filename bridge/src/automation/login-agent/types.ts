export type AgentEnvironment = { PATH?: string; LANG?: string; LOGSEQ_AI_DATA_DIR?: string };

export type LaunchctlResult = { ok: boolean; out: string };

export type AgentDeps = {
  platform: string;
  home: string;
  uid: number;
  /** Absolute path of the Node that runs this command; the agent will use the same one. */
  node: string;
  /** PATH and LANG from your Terminal, so the logseq and claude CLIs behave as when you tested them. */
  env: AgentEnvironment;
  /** Added to the agent's environment, for a runtime that needs a variable to act as Node. */
  runtimeEnvironment?: Record<string, string>;
  dataDir: string;
  logDir: string;
  port: number;
  launchctl: (args: string[]) => Promise<LaunchctlResult>;
  /** True if a bridge answers /v1/health on the port. */
  health: () => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
  out: (line: string) => void;
};

/** Safe, non-secret facts the panel may show about what starts the Bridge at login. */
export type AgentControlStatus = {
  supported: boolean;
  installed: boolean;
  loaded: boolean;
  state: string | null;
  pid: number | null;
  lastExit: string | null;
  /** The bridge that answered the request was healthy when this was read. */
  bridgeHealthy: boolean;
};

/** The panel can only request a few fixed operations, never an arbitrary command. */
export type AgentControlAction = {
  status: AgentControlStatus;
  /** The operation ends or replaces this process just after the HTTP reply is sent. */
  scheduled: boolean;
  message: string;
};

export type AgentController = {
  status: () => Promise<AgentControlStatus>;
  install: () => Promise<AgentControlAction>;
  restart: () => Promise<AgentControlAction>;
  /** Absent on macOS, where launchd itself stops the Bridge and the uninstall app removes it. */
  stop?: () => Promise<AgentControlAction>;
  uninstall?: () => Promise<AgentControlAction>;
};

export type AgentPlistOptions = {
  node: string;
  script: string;
  logFile: string;
  env: AgentEnvironment;
  runtimeEnvironment?: Record<string, string>;
};
export type DefaultAgentDepsOptions = { dataDir: string; logDir: string; port: number };
