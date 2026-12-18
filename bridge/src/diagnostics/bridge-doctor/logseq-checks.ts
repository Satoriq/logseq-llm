import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { displayText } from '../../../../core/src/shared/text-format.ts';
import type { LogseqCli } from '../../tools/logseq-cli/index.ts';
import { missingFlags } from './command-checks.ts';
import type { DoctorContext } from './types.ts';

/** `owner-source` of a worker that the Logseq app runs itself. */
const APP_OWNER = 'electron';
const CLI_OWNER = 'cli';

type ServerRecord = { graph?: unknown; 'owner-source'?: unknown };

/** Options the bridge passes per CLI command; doctor checks the installed CLI still lists them. */
const CLI_COMMANDS_USED: Record<string, string[]> = {
  show: ['--page', '--uuid', '--id', '--level', '--linked-references'],
  'search block': ['--content'],
  'search page': ['--content'],
  'list task': ['--status', '--limit'],
  'list page': ['--journal-only', '--limit'],
  query: ['--query', '--inputs'],
  'upsert block': [
    '--target-uuid',
    '--target-page',
    '--pos',
    '--content',
    '--blocks-file',
    '--dry-run',
    '--update-tags',
  ],
  'upsert task': ['--status', '--content', '--target-page'],
  'remove block': ['--uuid', '--id'],
};

export async function checkVersionAndGraphs({ config, recordCheck }: DoctorContext, cli: LogseqCli): Promise<void> {
  const version = await cli.runDiagnostic(['--version']);
  recordCheck({
    name: 'logseq --version',
    ok: version.ok,
    detail: (version.stdout || version.stderr).trim().split('\n')[0] ?? '',
  });

  const graphs = await cli.runDiagnostic(['graph', 'list']);
  recordCheck({
    name: 'logseq graph list',
    ok: graphs.ok,
    detail: graphs.ok ? `${graphs.stdout.trim().split('\n').length} line(s) of output` : graphs.stderr.trim(),
  });

  const name = 'configured graph';

  if (config.graph === null) {
    recordCheck({
      name,
      ok: false,
      warnOnly: true,
      detail:
        "graph is null in config.json, so tools use the CLI's current graph. Set it to your sandbox graph for testing.",
    });
  } else if (graphs.ok) {
    recordCheck({ name, ok: graphs.stdout.includes(config.graph), detail: config.graph, warnOnly: true });
  }
}

/**
 * Which process serves each graph. If the app doesn't have a graph open, the CLI starts
 * its own background worker for it ("owner-source: cli") and leaves it running.
 */
export async function checkServers({ config, recordCheck }: DoctorContext, cli: LogseqCli): Promise<void> {
  const servers = await cli.runDiagnostic(['server', 'list', '--output=json']);
  const records = (servers.json as { data?: { servers?: unknown } } | null)?.data?.servers;

  if (!Array.isArray(records)) {
    recordCheck({
      name: 'server list',
      ok: false,
      warnOnly: true,
      detail: 'could not read `logseq server list --output=json`',
    });
    return;
  }

  const serverRecords = records as ServerRecord[];

  if (config.graph !== null) {
    const owner = serverRecords.find((serverRecord) => serverRecord.graph === config.graph);
    recordCheck({
      name: 'graph served by the app',
      ok: owner?.['owner-source'] === APP_OWNER,
      warnOnly: true,
      detail: graphServerDetail(config.graph, owner),
    });
  }

  const cliOwnedGraphs = serverRecords
    .filter((serverRecord) => serverRecord['owner-source'] === CLI_OWNER)
    .map((serverRecord) => JSON.stringify(String(serverRecord.graph)));
  recordCheck({
    name: 'background CLI workers',
    ok: cliOwnedGraphs.length === 0,
    warnOnly: true,
    detail:
      cliOwnedGraphs.length === 0
        ? 'none'
        : `running for: ${cliOwnedGraphs.join(', ')} (started by the CLI because the app did not have that graph open; stop with: logseq server stop --graph="<name>")`,
  });
}

function graphServerDetail(graph: string, server: ServerRecord | undefined): string {
  if (!server) return `no worker for "${graph}" yet (open it in Logseq)`;

  const owner = String(server['owner-source']);
  const advice = owner === APP_OWNER ? '' : ' (open it in Logseq so edits in the app and the CLI share one worker)';
  return `"${graph}" is served by ${owner}${advice}`;
}

/** Writes (step 3): the graph must be listed in writeGraphs, and the AI-GENERATED tag must exist. */
export async function checkWrites({ config, recordCheck }: DoctorContext, cli: LogseqCli): Promise<void> {
  const { graph, aiTag } = config;
  if (graph === null) return;

  const canWrite = config.writeGraphs.includes(graph);
  recordCheck({
    name: 'writes',
    ok: canWrite,
    warnOnly: true,
    detail: canWrite
      ? `allowed for "${graph}" (each write still needs Apply in the panel)`
      : `off for "${graph}" (add it to "writeGraphs" in config.json to allow approved writes)`,
  });
  const hasTag = await tagExists(cli, graph, aiTag);
  recordCheck({
    name: `#${aiTag} tag`,
    ok: hasTag || canWrite,
    warnOnly: true,
    detail: aiTagDetail(hasTag, canWrite),
  });
}

async function tagExists(cli: LogseqCli, graph: string, tagName: string): Promise<boolean> {
  const tag = await cli.run({ command: ['search', 'tag'], graph, options: { content: tagName } });
  const items = (tag.json as { data?: { items?: unknown } } | null)?.data?.items;
  if (!tag.ok || !Array.isArray(items)) return false;

  return (items as { 'block/title'?: unknown; title?: unknown }[]).some(
    (item) => displayText(item['block/title'] ?? item.title).toLowerCase() === tagName.toLowerCase(),
  );
}

function aiTagDetail(hasTag: boolean, canWrite: boolean): string {
  if (hasTag) return 'exists';

  return canWrite ? 'not there yet; the bridge creates it with the first write' : 'missing (writes are off anyway)';
}

/** Checks every option the Bridge passes, and saves the help texts for later comparison. */
export async function checkCommandOptions(
  { paths, recordCheck, output }: DoctorContext,
  cli: LogseqCli,
): Promise<void> {
  const top = await cli.runDiagnostic(['--help']);
  const helpParts = [`=== logseq --help\n${top.stdout}${top.stderr}`];

  for (const [command, needed] of Object.entries(CLI_COMMANDS_USED)) {
    const help = await cli.runDiagnostic([...command.split(' '), '--help']);
    const text = `${help.stdout}${help.stderr}`;
    helpParts.push(`=== logseq ${command} --help\n${text}`);
    const missing = missingFlags(text, needed);
    recordCheck({
      name: `logseq ${command} options`,
      ok: help.ok && missing.length === 0,
      warnOnly: true,
      detail: missingFlagsDetail(help.ok, missing),
    });
  }

  const helpFile = join(paths.doctor, 'logseq-cli-help.txt');
  await writeFile(helpFile, helpParts.join('\n\n'), { mode: 0o600 });
  output(`      saved CLI help to ${helpFile}`);
}

function missingFlagsDetail(helpWorked: boolean, missing: readonly string[]): string {
  if (!helpWorked) return 'help failed';

  return missing.length === 0 ? 'all expected options listed' : `not listed: ${missing.join(', ')}`;
}
