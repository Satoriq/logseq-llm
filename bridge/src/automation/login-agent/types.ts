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
  dataDir: string;
  logDir: string;
  port: number;
  launchctl: (args: string[]) => Promise<LaunchctlResult>;
  /** True if a bridge answers /v1/health on the port. */
  health: () => Promise<boolean>;
  sleep: (ms: number) => Promise<void>;
  out: (line: string) => void;
};

/** Safe, non-secret facts the panel may show about the optional macOS login agent. */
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

/** The panel can only request two fixed LaunchAgent operations—never an arbitrary command. */
export type AgentControlAction = {
  status: AgentControlStatus;
  /** The operation will hand this process over to launchd just after the HTTP reply is sent. */
  scheduled: boolean;
  message: string;
};

export type AgentController = {
  status: () => Promise<AgentControlStatus>;
  install: () => Promise<AgentControlAction>;
  restart: () => Promise<AgentControlAction>;
};

export type AgentPlistOptions = { node: string; script: string; logFile: string; env: AgentEnvironment };
export type DefaultAgentDepsOptions = { dataDir: string; logDir: string; port: number };
