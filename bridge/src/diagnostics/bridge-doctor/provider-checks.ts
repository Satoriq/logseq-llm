import { selectedClaude } from '../../providers/claude-cli-provider/claude-source.ts';
import { homedir } from 'node:os';
import { Settings } from '../../configuration/bridge-settings/index.ts';
import { chooseCodex, locateCodex } from '../../providers/codex-locator/index.ts';
import { checkFlags, isExecutable, runCommand } from './command-checks.ts';
import type { DoctorContext } from './types.ts';

const CLAUDE_FLAGS_NEEDED = [
  '--print',
  '--input-format',
  '--output-format',
  '--include-partial-messages',
  '--verbose',
  '--restricted',
  '--tools',
  '--strict-mcp-config',
  '--mcp-config',
  '--allowedTools',
  '--disallowedTools',
  '--permission-mode',
  '--permission-prompts',
  '--disable-slash-commands',
  '--system-prompt',
  '--system-prompt-snapshot',
  '--model',
  '--effort',
  '--session-id',
  '--resume',
];

const CODEX_FLAGS_NEEDED = [
  '--json',
  '--image',
  '--ignore-user-config',
  '--ignore-rules',
  '--skip-git-repo-check',
  '--disable',
  '--config',
];

export async function checkClaude(context: DoctorContext): Promise<void> {
  const { recordCheck } = context;
  const picked = await diagnosticSettings(context).claudeSource();
  const claudeBin = await selectedClaude(context.config.claudeBin, picked).catch(() => null);
  if (!claudeBin) {
    recordCheck({ name: 'claude binary', ok: false, detail: 'Claude Desktop CLI unavailable' });
    return;
  }
  const isRunnable = await isExecutable(claudeBin);
  recordCheck({ name: 'claude binary', ok: isRunnable, detail: claudeBin });
  if (!isRunnable) return;

  const version = await runCommand(claudeBin, ['--version']);
  recordCheck({ name: 'claude --version', ok: version.ok, detail: (version.out || version.error).trim() });
  await checkFlags(context, 'claude flags', {
    binaryPath: claudeBin,
    commandArguments: ['--help'],
    needed: CLAUDE_FLAGS_NEEDED,
  });
}

/**
 * Codex (the local ChatGPT login, not an API key): the ChatGPT extension's copy or the standalone
 * CLI, whichever the panel's Engine dialog picked, found the same way a turn finds it.
 */
export async function checkCodex(context: DoctorContext): Promise<void> {
  const { recordCheck } = context;
  const { binaryPath, sourceLabel } = await findCodex(context);
  recordCheck({
    name: 'codex binary',
    ok: binaryPath !== null,
    detail: binaryPath ? `${sourceLabel}: ${binaryPath}` : `no ${sourceLabel} found`,
  });
  if (binaryPath === null) return;

  const version = await runCommand(binaryPath, ['--version']);
  recordCheck({
    name: 'codex --version',
    ok: version.ok,
    detail: (version.out || version.error).trim().split('\n').at(-1) ?? '',
  });
  await checkFlags(context, 'codex flags', {
    binaryPath,
    commandArguments: ['exec', '--help'],
    needed: CODEX_FLAGS_NEEDED,
  });
}

async function findCodex({
  config,
  paths,
}: DoctorContext): Promise<{ binaryPath: string | null; sourceLabel: string }> {
  const settings = diagnosticSettings({ config, paths });
  const located = await locateCodex({
    home: homedir(),
    pathVariable: process.env.PATH,
    arch: process.arch,
    configuredBin: config.codexBin,
  });
  const { path, source, extension } = chooseCodex(located, await settings.codexSource(), []);
  const extensionLabel = `ChatGPT extension${extension?.version ? ` ${extension.version}` : ''}`;
  return {
    binaryPath: path,
    sourceLabel:
      source === 'extension'
        ? extensionLabel
        : source === 'cli'
          ? 'configured CLI'
          : (located[source]?.label ?? 'selected Codex'),
  };
}

function diagnosticSettings({ config, paths }: Pick<DoctorContext, 'config' | 'paths'>) {
  return new Settings({
    file: paths.settings,
    graph: config.graph,
    fallback: () => ({ writes: false, edits: false, deletes: false }),
  });
}
