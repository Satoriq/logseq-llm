import { homedir } from 'node:os';
import { buildGraph } from '../application/bridge-runtime/index.ts';
import { runAgentCommandFor } from '../automation/agent-control.ts';
import { BRIDGE_SCRIPT } from '../automation/bridge-process.ts';
import type { DataPaths } from '../configuration/bridge-configuration/index.ts';
import { runDoctor } from '../diagnostics/bridge-doctor/index.ts';
import { checkClaude } from '../diagnostics/verify-claude.ts';
import { checkCodex } from '../diagnostics/verify-codex.ts';
import {
  connectClient,
  disconnectClient,
  isMcpClient,
  MCP_CLIENTS,
  readClientTokens,
} from '../mcp/client-connections/index.ts';
import { runStdio } from '../mcp/stdio-adapter/index.ts';
import { API_PRESETS } from '../providers/api-provider/index.ts';
import { CLAUDE_MODELS } from '../providers/claude-cli-provider/index.ts';
import { isEffort } from '../providers/provider-utils.ts';
import { runtimeEnvironment, runtimeProgram } from '../runtime/logseq-runtime.ts';
import { addKeyCommand, keychain } from '../security/keychain-secrets/index.ts';
import { loadOrCreateTokens, rotateTokens } from '../security/token-authentication/index.ts';
import { print, readFlagValue, setExitCode } from './command-arguments.ts';
import type { Command, CommandContext } from './command-arguments.ts';
import { runStartCommand } from './start-command.ts';
import { runToolCommand } from './tool-command.ts';

const DEFAULT_CHECK_PAGE = 'AI Test';
type McpClientName = (typeof MCP_CLIENTS)[number];

async function printToken(paths: DataPaths): Promise<void> {
  print((await loadOrCreateTokens(paths.tokens)).plugin);
}

async function printKeys(): Promise<void> {
  for (const preset of API_PRESETS) {
    const isSet = await keychain.has(preset.key);
    print(`${isSet ? 'set    ' : 'not set'}  ${preset.label}`);
    if (isSet) continue;

    print(`         get a key: ${preset.keysPage}`);
    print(`         then run:  ${addKeyCommand(preset.key)}`);
  }

  print(
    '\nThe key is asked for at a hidden prompt. The panel offers a provider within 30 seconds of its key being added.',
  );
}

async function replaceTokens(paths: DataPaths): Promise<void> {
  await rotateTokens(paths.tokens);
  print('New tokens written. Restart the bridge and paste the new plugin token into the plugin settings.');
}

async function runDoctorCommand({ args, config, paths }: CommandContext): Promise<void> {
  const samplePage = readFlagValue(args, '--sample-page');
  const sampleSearch = readFlagValue(args, '--sample-search');
  setExitCode(
    await runDoctor({
      config,
      paths,
      ...(samplePage !== undefined ? { samplePage } : {}),
      ...(sampleSearch !== undefined ? { sampleSearch } : {}),
    }),
  );
}

async function runCheckClaudeCommand({ args, config, paths }: CommandContext): Promise<void> {
  const model = readFlagValue(args, '--model') ?? 'sonnet';
  const modelIds = CLAUDE_MODELS.map(({ id }) => id);
  if (!modelIds.includes(model)) throw new Error(`--model must be one of ${modelIds.join(', ')}`);

  const effort = readFlagValue(args, '--effort') ?? 'low';

  if (!isEffort(effort) || effort === 'off') {
    throw new Error('--effort must be auto, low, medium, high, xhigh or max');
  }

  const page = readFlagValue(args, '--page') ?? DEFAULT_CHECK_PAGE;
  setExitCode(await checkClaude({ config, paths, page, model, effort, web: args.includes('--web') }));
}

async function runCheckCodexCommand({ args, config, paths }: CommandContext): Promise<void> {
  const page = readFlagValue(args, '--page') ?? DEFAULT_CHECK_PAGE;
  setExitCode(await checkCodex({ config, paths, page }));
}

async function runAgentCommand({ args, config, paths }: CommandContext): Promise<void> {
  setExitCode(await runAgentCommandFor(args[0] ?? '', { paths, port: config.port }));
}

function requireClient(command: string, name: string | undefined): McpClientName {
  if (!isMcpClient(name)) throw new Error(`${command}: name an app: ${MCP_CLIENTS.join(' or ')}`);

  return name;
}

function backupNote(file: string): string {
  return `(changed ${file}; the old version is next to it, ending in .logseq-ai.bak).`;
}

async function runConnectCommand({ args, paths }: CommandContext): Promise<void> {
  const client = requireClient('connect', args[0]);
  const file = await connectClient(client, {
    tokensFile: paths.mcpClients,
    home: homedir(),
    node: runtimeProgram(),
    script: BRIDGE_SCRIPT,
    runtimeEnvironment: runtimeEnvironment(),
  });
  print(`Connected ${client} ${backupNote(file)}`);
  print('Quit and reopen the app. No bridge restart is needed.');
}

async function runDisconnectCommand({ args, paths }: CommandContext): Promise<void> {
  const client = requireClient('disconnect', args[0]);
  const file = await disconnectClient(client, { tokensFile: paths.mcpClients, home: homedir() });
  print(`Disconnected ${client} ${backupNote(file)}`);
  print('Its token stopped working right away.');
}

/** Started by Claude Desktop or Codex. stdout carries MCP messages only. */
async function runMcpCommand({ args, config, paths }: CommandContext): Promise<void> {
  const client = requireClient('mcp', args[0]);
  await runStdio({
    port: config.port,
    token: async () => (await readClientTokens(paths.mcpClients))[client],
    input: process.stdin,
    output: process.stdout,
  });
}

function runToolsCommand({ config, paths }: CommandContext): Promise<void> {
  for (const tool of buildGraph(config, { paths }).tools) print(`${tool.name} (${tool.kind})\n  ${tool.description}`);
  return Promise.resolve();
}

/** Commands that must work even when `config.json` is broken. */
export const SETUP_COMMANDS: ReadonlyMap<string, (paths: DataPaths) => Promise<void>> = new Map([
  ['token', printToken],
  ['keys', printKeys],
  ['rotate-token', replaceTokens],
]);

export const COMMANDS: ReadonlyMap<string, Command> = new Map([
  ['doctor', runDoctorCommand],
  ['check-claude', runCheckClaudeCommand],
  ['check-codex', runCheckCodexCommand],
  ['agent', runAgentCommand],
  ['connect', runConnectCommand],
  ['disconnect', runDisconnectCommand],
  ['mcp', runMcpCommand],
  ['tools', runToolsCommand],
  ['tool', runToolCommand],
  ['start', runStartCommand],
]);
