import type { BridgeConfig, DataPaths } from '../configuration/bridge-configuration/index.ts';

/** What every command gets once the data folder and `config.json` are ready. */
export type CommandContext = { args: string[]; config: BridgeConfig; paths: DataPaths };
export type Command = (context: CommandContext) => Promise<void>;

export function readFlagValue(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;

  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`${name} needs a value`);

  return value;
}

export function print(text: string): void {
  process.stdout.write(`${text}\n`);
}

export function setExitCode(hasSucceeded: boolean): void {
  process.exitCode = hasSucceeded ? 0 : 1;
}
