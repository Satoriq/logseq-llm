import { homedir } from 'node:os';
import type { BridgeConfig, DataPaths } from '../configuration/bridge-configuration/index.ts';
import { Settings } from '../configuration/bridge-settings/index.ts';
import { chooseCodex, locateCodex } from '../providers/codex-locator/index.ts';
import { codexArgs } from '../providers/codex-cli-provider/index.ts';
import { formatDiagnosticCommand, runProviderCheck } from './provider-check/index.ts';

/**
 * One real, constrained Codex turn through bridge → local CLI → /mcp → filtered graph tool.
 * It uses the account signed into the user's own Codex CLI, just like an ordinary Codex message.
 */
export async function checkCodex(options: {
  config: BridgeConfig;
  paths: DataPaths;
  page: string;
  out?: (line: string) => void;
}): Promise<boolean> {
  // The same Codex a panel turn would run: the extension's newest copy or the standalone CLI.
  const codexSettings = new Settings({
    file: options.paths.settings,
    graph: options.config.graph,
    fallback: () => ({ writes: false, edits: false, deletes: false }),
  });
  const codexPath =
    chooseCodex(
      await locateCodex({
        home: homedir(),
        pathVariable: process.env.PATH,
        arch: process.arch,
        configuredBin: options.config.codexBin,
      }),
      await codexSettings.codexSource(),
      [],
    ).path ?? 'codex';
  return runProviderCheck({
    config: options.config,
    paths: options.paths,
    page: options.page,
    providerId: 'codex',
    providerLabel: 'codex',
    model: 'default',
    effort: 'medium',
    out: options.out,
    commandLine: (runtime, port) =>
      formatDiagnosticCommand(
        codexPath,
        codexArgs({
          bridgeUrl: `http://127.0.0.1:${port}`,
          allowedTools: runtime.mcp.toolNames(),
          model: 'default',
          effort: 'medium',
          web: false,
          systemPromptFile: '<data>/run/system-<turn>.md',
        }),
      ),
  });
}
