export type AutoApprove = { writes: boolean; edits: boolean; deletes: boolean };

/** Deliberately powerful graph reads. Kept per graph, disabled unless the user opts in. */
export type AdvancedGraphTools = { enabled: boolean; localOnly: boolean };

/** Claude Code's own sandbox settings, by their names there. */
export type SandboxChoice = { enabled: boolean; failIfUnavailable: boolean; allowUnsandboxedCommands: boolean; autoAllowBashIfSandboxed: boolean };

/** A provider and one of its models: who a local model may ask, or answers @ai. */
export type ModelChoice = { provider: string; model: string };

export type StoredSettings = {
  autoApprove?: unknown;
  advancedGraphTools?: unknown;
  bannedWords?: unknown;
  apiTimeoutMinutes?: unknown;
  consult?: unknown;
  worker?: unknown;
  workerAuto?: unknown;
  workerWeb?: unknown;
  sandbox?: unknown;
  codexSource?: unknown;
  memoryWords?: unknown;
};

export type SettingsOptions = {
  file: string;
  graph: string | null;
  fallback: (graph: string | null) => AutoApprove;
};
