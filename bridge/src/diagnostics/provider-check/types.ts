import type { Runtime } from '../../application/bridge-runtime/index.ts';
import type { BridgeConfig, DataPaths } from '../../configuration/bridge-configuration/index.ts';
import type { Effort } from '../../providers/provider-types.ts';

export type CheckOutput = (line: string) => void;
export type ProviderCheckOptions = {
  config: BridgeConfig;
  paths: DataPaths;
  page: string;
  providerId: string;
  model: string;
  effort: Effort;
  providerLabel: string;
  commandLine: (runtime: Runtime, port: number) => string;
  web?: boolean;
  out?: CheckOutput;
};
