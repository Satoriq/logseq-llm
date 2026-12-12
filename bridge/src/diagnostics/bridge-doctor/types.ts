import type { BridgeConfig, DataPaths } from '../../configuration/bridge-configuration/index.ts';

export type DoctorCheck = { name: string; ok: boolean; detail: string; warnOnly?: boolean };
export type DoctorCommandResult = { ok: boolean; out: string; err: string };
export type DoctorOptions = {
  config: BridgeConfig;
  paths: DataPaths;
  /** Save `show --page=<title>` JSON output, to learn the CLI's JSON shape. */
  samplePage?: string;
  /** Save `search block --content=<text>` JSON output. */
  sampleSearch?: string;
  out?: (line: string) => void;
};
