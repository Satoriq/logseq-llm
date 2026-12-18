import type { AutoApprove } from '../../../../core/src/contracts/bridge-settings.ts';

export type {
  AdvancedGraphTools,
  AutoApprove,
  ModelChoice,
  SandboxChoice,
} from '../../../../core/src/contracts/bridge-settings.ts';

export type StoredSettings = {
  autoApprove?: unknown;
  advancedGraphTools?: unknown;
  bannedWords?: unknown;
  workLimits?: unknown;
  apiTimeoutMinutes?: unknown;
  consult?: unknown;
  worker?: unknown;
  workerAuto?: unknown;
  aiTagEnabled?: unknown;
  workerWeb?: unknown;
  sandbox?: unknown;
  claudeSource?: unknown;
  codexSource?: unknown;
  memoryWords?: unknown;
  memoryAuto?: unknown;
};

export type SettingsOptions = {
  file: string;
  graph: string | null;
  fallback: (graph: string | null) => AutoApprove;
};
