import type { BridgeConfig, DataPaths } from '../configuration/bridge-configuration/index.ts';
import { claudeArgs } from '../providers/claude-cli-provider/index.ts';
import type { Effort } from '../providers/provider-types.ts';
import { formatDiagnosticCommand, runProviderCheck } from './provider-check/index.ts';

/**
 * One real claude turn through the whole path: bridge → claude -p (your Pro login)
 * → /mcp → filtered graph tool → answer. Uses a little of your Pro usage.
 */
export async function checkClaude(options: {
  config: BridgeConfig;
  paths: DataPaths;
  page: string;
  model: string;
  effort: Effort;
  /** Test web search instead of the graph tools. */
  web?: boolean;
  out?: (line: string) => void;
}): Promise<boolean> {
  return runProviderCheck({
    config: options.config,
    paths: options.paths,
    page: options.page,
    providerId: 'claude',
    providerLabel: 'claude',
    model: options.model,
    effort: options.effort,
    web: options.web,
    out: options.out,
    commandLine: (runtime) => formatDiagnosticCommand(options.config.claudeBin, claudeArgs({
      mcpConfigPath: '<data>/run/mcp-<turn>.json',
      allowedTools: runtime.mcp.toolNames().map((toolName) => `mcp__lsq__${toolName}`),
      systemPromptFile: '<data>/run/system-<turn>.md',
      model: options.model,
      effort: options.effort,
      sessionId: '<new uuid>',
      resume: false,
      restricted: options.config.claudeRestricted,
      web: options.web === true,
    })),
  });
}
