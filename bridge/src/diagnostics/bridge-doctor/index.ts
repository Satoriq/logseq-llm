import { stat } from 'node:fs/promises';
import { MIN_NODE_MAJOR } from '../../configuration/bridge-configuration/index.ts';
import { formatFileMode, HAS_FILE_MODES, isOwnerOnly, isWritableByOthers } from '../../security/file-modes.ts';
import { LogseqCli } from '../../tools/logseq-cli/index.ts';
import { isExecutable } from './command-checks.ts';
import { checkCommandOptions, checkServers, checkVersionAndGraphs, checkWrites } from './logseq-checks.ts';
import { checkClaude, checkCodex } from './provider-checks.ts';
import { saveRequestedSamples } from './sample-reports.ts';
import type { DoctorCheck, DoctorContext, DoctorOptions } from './types.ts';

export type { DoctorOptions } from './types.ts';
export { userPropertyRefIds } from './user-property-refs.ts';

/**
 * Read-only diagnostics. Nothing here writes to a graph or changes a setting.
 * Files written: <data>/doctor/*.txt|json (help texts and, only when asked, samples).
 */
export async function runDoctor(options: DoctorOptions): Promise<boolean> {
  const output = options.out ?? ((line: string) => process.stdout.write(`${line}\n`));
  const checks: DoctorCheck[] = [];
  const context: DoctorContext = {
    config: options.config,
    paths: options.paths,
    output,
    recordCheck: (check) => {
      checks.push(check);
      output(`${checkMark(check)}  ${check.name}: ${check.detail}`);
    },
  };

  checkNode(context);
  await checkDataFiles(context);
  await checkLogseq(context, options);
  await checkClaude(context);
  await checkCodex(context);

  const failed = checks.filter((check) => !check.ok && !check.warnOnly).length;
  const warned = checks.filter((check) => !check.ok && check.warnOnly).length;
  output(`\n${failed === 0 ? 'doctor: OK' : `doctor: ${failed} failed`}${warned ? `, ${warned} warning(s)` : ''}`);
  return failed === 0;
}

function checkMark(check: DoctorCheck): string {
  if (check.ok) return 'ok  ';

  return check.warnOnly ? 'warn' : 'FAIL';
}

function checkNode({ recordCheck }: DoctorContext): void {
  const { node } = process.versions;
  recordCheck({
    name: 'node',
    ok: Number(node.split('.')[0]) >= MIN_NODE_MAJOR,
    detail: `v${node} (need >= ${MIN_NODE_MAJOR}) at ${process.execPath}`,
  });
}

async function checkDataFiles({ paths, recordCheck }: DoctorContext): Promise<void> {
  const dataDirectoryStats = await stat(paths.root);
  recordCheck({
    name: 'data dir',
    ok: !HAS_FILE_MODES || isOwnerOnly(dataDirectoryStats.mode),
    detail: `${paths.root} mode ${formatFileMode(dataDirectoryStats.mode)} (want 700)`,
  });

  try {
    const configFileStats = await stat(paths.config);
    // Others must not be able to change the config (it holds the allow/deny lists).
    recordCheck({
      name: 'config.json',
      ok: !HAS_FILE_MODES || !isWritableByOthers(configFileStats.mode),
      detail: `${paths.config} mode ${formatFileMode(configFileStats.mode)} (want 600; run: chmod 600 on it)`,
    });
  } catch {
    recordCheck({ name: 'config.json', ok: false, detail: `missing: ${paths.config}` });
  }
}

async function checkLogseq(context: DoctorContext, options: DoctorOptions): Promise<void> {
  const { logseqBin, cliTimeoutMs } = context.config;
  const isRunnable = await isExecutable(logseqBin);
  context.recordCheck({ name: 'logseq binary', ok: isRunnable, detail: logseqBin });
  if (!isRunnable) return;

  const cli = new LogseqCli({ bin: logseqBin, writeGraphs: [], timeoutMs: cliTimeoutMs, concurrency: 1 });
  await checkVersionAndGraphs(context, cli);
  await checkServers(context, cli);
  await checkWrites(context, cli);
  await checkCommandOptions(context, cli);
  await saveRequestedSamples(context, cli, options);
}
