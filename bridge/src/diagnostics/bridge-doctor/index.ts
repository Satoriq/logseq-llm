import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MIN_NODE_MAJOR } from '../../configuration/bridge-configuration/index.ts';
import { Settings } from '../../configuration/bridge-settings/index.ts';
import { chooseCodex, locateCodex } from '../../providers/codex-locator/index.ts';
import { LogseqCli } from '../../tools/logseq-cli/index.ts';
import type { CliResult } from '../../tools/logseq-cli/index.ts';
import { PROPERTIES_QUERY } from '../../graph/graph-reader/index.ts';
import { ednString } from '../../graph/edn-serialization.ts';
import type { DoctorCheck, DoctorCommandResult, DoctorOptions } from './types.ts';

export type { DoctorOptions } from './types.ts';

/**
 * Read-only diagnostics. Nothing here writes to a graph or changes a setting.
 * Files written: <data>/doctor/*.txt|json (help texts and, only when asked, samples).
 */

/** Options the bridge passes per CLI command; doctor checks the installed CLI still lists them. */
const CLI_COMMANDS_USED: Record<string, string[]> = {
  show: ['--page', '--uuid', '--id', '--level', '--linked-references'],
  'search block': ['--content'],
  'search page': ['--content'],
  'list task': ['--status', '--limit'],
  'list page': ['--journal-only', '--limit'],
  query: ['--query', '--inputs'],
  'upsert block': ['--target-uuid', '--target-page', '--pos', '--content', '--blocks-file', '--dry-run', '--update-tags'],
  'upsert task': ['--status', '--content', '--target-page'],
  'remove block': ['--uuid', '--id'],
};

const SAMPLE_BLOCKS_QUERY =
  '[:find (pull ?b [* {:block/tags [:db/id :db/ident :block/title]} {:block/refs [:db/id :block/title]}]) :in $ ?t :where [?p :block/title ?t] [?b :block/page ?p]]';
// The same property list the reader uses: types, cardinality, public flag, fixed choices.
const SAMPLE_PROPERTIES_QUERY = PROPERTIES_QUERY;
const SAMPLE_VALUES_QUERY =
  '[:find (pull ?e [:db/id :db/ident :block/uuid :block/title :block/name :block/journal-day :logseq.property/value ' +
  '{:logseq.property/created-from-property [:db/id]} {:block/closed-value-property [:db/id :block/title]}]) :in $ [?e ...]]';

/** Collects entity ids referenced from user-property attributes anywhere in a CLI JSON result. */
export function userPropertyRefIds(json: unknown): number[] {
  const referencedIds = new Set<number>();
  const readReferenceId = (value: unknown): number | null => {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const entity = value as Record<string, unknown>;
      const id = entity['db/id'] ?? entity[':db/id'];
      if (typeof id === 'number' && Number.isInteger(id)) return id;
    }
    return null;
  };
  const collectReferenceIds = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) collectReferenceIds(item);
      return;
    }
    if (value === null || typeof value !== 'object') return;
    for (const [propertyName, propertyValue] of Object.entries(value as Record<string, unknown>)) {
      if (/^:?(?:user\.property|plugin\.property\.[^/]+|logseq\.property(?:\.[a-z-]+)?)\//.test(propertyName) || /^:?block\/alias$/.test(propertyName)) {
        for (const item of Array.isArray(propertyValue) ? propertyValue : [propertyValue]) {
          const id = readReferenceId(item);
          if (id !== null) referencedIds.add(id);
          // Small integers may be ids; dates (ms) and other numbers are values.
          else if (typeof item === 'number' && Number.isInteger(item) && item < 1e9) referencedIds.add(item);
        }
      }
      collectReferenceIds(propertyValue);
    }
  };
  collectReferenceIds(json);
  return [...referencedIds];
}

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

const CODEX_FLAGS_NEEDED = ['--json', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--approve-for-me', '--disable', '--config'];

function runCommand(binaryPath: string, commandArguments: string[], timeoutMs = 20000): Promise<DoctorCommandResult> {
  return new Promise((resolve) => {
    execFile(binaryPath, commandArguments, { shell: false, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({ ok: !error, out: stdout, err: error && typeof error.code !== 'number' ? error.message : stderr });
    });
  });
}

function flagsIn(text: string): Set<string> {
  return new Set(text.match(/--[a-zA-Z][a-zA-Z0-9-]*/g) ?? []);
}

async function isExecutable(binaryPath: string): Promise<boolean> {
  try {
    await access(binaryPath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export async function runDoctor(options: DoctorOptions): Promise<boolean> {
  const output = options.out ?? ((line: string) => process.stdout.write(line + '\n'));
  const { config, paths } = options;
  const checks: DoctorCheck[] = [];
  const recordCheck = (check: DoctorCheck): void => {
    checks.push(check);
    output(`${check.ok ? 'ok  ' : check.warnOnly ? 'warn' : 'FAIL'}  ${check.name}: ${check.detail}`);
  };

  // Node
  const major = Number(process.versions.node.split('.')[0]);
  recordCheck({ name: 'node', ok: major >= MIN_NODE_MAJOR, detail: `v${process.versions.node} (need >= ${MIN_NODE_MAJOR}) at ${process.execPath}` });

  // Data dir permissions
  const dataDirectoryStats = await stat(paths.root);
  recordCheck({ name: 'data dir', ok: (dataDirectoryStats.mode & 0o077) === 0, detail: `${paths.root} mode ${(dataDirectoryStats.mode & 0o777).toString(8)} (want 700)` });
  try {
    const configFileStats = await stat(paths.config);
    // Others must not be able to change the config (it holds the allow/deny lists).
    recordCheck({ name: 'config.json', ok: (configFileStats.mode & 0o022) === 0, detail: `${paths.config} mode ${(configFileStats.mode & 0o777).toString(8)} (want 600; run: chmod 600 on it)` });
  } catch {
    recordCheck({ name: 'config.json', ok: false, detail: `missing: ${paths.config}` });
  }

  // logseq CLI
  const logseqOk = await isExecutable(config.logseqBin);
  recordCheck({ name: 'logseq binary', ok: logseqOk, detail: config.logseqBin });
  if (logseqOk) {
    const cli = new LogseqCli({ bin: config.logseqBin, writeGraphs: [], timeoutMs: config.cliTimeoutMs, concurrency: 1 });
    const version = await cli.runDiagnostic(['--version']);
    recordCheck({ name: 'logseq --version', ok: version.ok, detail: (version.stdout || version.stderr).trim().split('\n')[0] ?? '' });

    const graphs = await cli.runDiagnostic(['graph', 'list']);
    recordCheck({ name: 'logseq graph list', ok: graphs.ok, detail: graphs.ok ? `${graphs.stdout.trim().split('\n').length} line(s) of output` : graphs.stderr.trim() });
    if (graphs.ok && config.graph !== null) {
      recordCheck({ name: 'configured graph', ok: graphs.stdout.includes(config.graph), detail: config.graph, warnOnly: true });
    } else if (config.graph === null) {
      recordCheck({ name: 'configured graph', ok: false, warnOnly: true, detail: 'graph is null in config.json, so tools use the CLI\'s current graph. Set it to your sandbox graph for testing.' });
    }

    // Which process serves each graph. If the app doesn't have a graph open, the CLI starts
    // its own background worker for it ("owner-source: cli") and leaves it running.
    const servers = await cli.runDiagnostic(['server', 'list', '--output=json']);
    const serverRecords = ((servers.json as { data?: { servers?: unknown } } | null)?.data?.servers ?? null) as
      | { graph?: unknown; 'owner-source'?: unknown }[]
      | null;
    if (Array.isArray(serverRecords)) {
      const cliOwnedGraphs = serverRecords.filter((serverRecord) => serverRecord['owner-source'] === 'cli').map((serverRecord) => String(serverRecord.graph));
      const configuredGraphServer = serverRecords.find((serverRecord) => serverRecord.graph === config.graph);
      if (config.graph !== null) {
        recordCheck({
          name: 'graph served by the app',
          ok: configuredGraphServer !== undefined && configuredGraphServer['owner-source'] === 'electron',
          warnOnly: true,
          detail:
            configuredGraphServer === undefined
              ? `no worker for "${config.graph}" yet (open it in Logseq)`
              : `"${config.graph}" is served by ${String(configuredGraphServer['owner-source'])}${configuredGraphServer['owner-source'] === 'electron' ? '' : ' (open it in Logseq so edits in the app and the CLI share one worker)'}`,
        });
      }
      recordCheck({
        name: 'background CLI workers',
        ok: cliOwnedGraphs.length === 0,
        warnOnly: true,
        detail:
          cliOwnedGraphs.length === 0
            ? 'none'
            : `running for: ${cliOwnedGraphs.map((graphName) => JSON.stringify(graphName)).join(', ')} (started by the CLI because the app did not have that graph open; stop with: logseq server stop --graph="<name>")`,
      });
    } else {
      recordCheck({ name: 'server list', ok: false, warnOnly: true, detail: 'could not read `logseq server list --output=json`' });
    }

    // Writes (step 3): the graph must be listed in writeGraphs, and the AI-GENERATED tag must exist.
    if (config.graph !== null) {
      const canWrite = config.writeGraphs.includes(config.graph);
      recordCheck({
        name: 'writes',
        ok: canWrite,
        warnOnly: true,
        detail: canWrite
          ? `allowed for "${config.graph}" (each write still needs Apply in the panel)`
          : `off for "${config.graph}" (add it to "writeGraphs" in config.json to allow approved writes)`,
      });
      const tag = await cli.run({ command: ['search', 'tag'], graph: config.graph, options: { content: config.aiTag } });
      const tagItems = ((tag.json as { data?: { items?: unknown } } | null)?.data?.items ?? []) as { 'block/title'?: unknown; title?: unknown }[];
      const hasTag = tag.ok && Array.isArray(tagItems) && tagItems.some((tagItem) => String(tagItem['block/title'] ?? tagItem.title ?? '').toLowerCase() === config.aiTag.toLowerCase());
      recordCheck({
        name: `#${config.aiTag} tag`,
        ok: hasTag || canWrite,
        warnOnly: true,
        detail: hasTag ? 'exists' : canWrite ? 'not there yet; the bridge creates it with the first write' : 'missing (writes are off anyway)',
      });
    }

    const helpParts: string[] = [];
    const top = await cli.runDiagnostic(['--help']);
    helpParts.push(`=== logseq --help\n${top.stdout}${top.stderr}`);
    for (const [command, needed] of Object.entries(CLI_COMMANDS_USED)) {
      const args = [...command.split(' '), '--help'];
      const help = await cli.runDiagnostic(args);
      const text = `${help.stdout}${help.stderr}`;
      helpParts.push(`=== logseq ${command} --help\n${text}`);
      const listed = flagsIn(text);
      const missing = needed.filter((requiredFlag) => !listed.has(requiredFlag));
      recordCheck({
        name: `logseq ${command} options`,
        ok: help.ok && missing.length === 0,
        warnOnly: true,
        detail: !help.ok ? 'help failed' : missing.length === 0 ? 'all expected options listed' : `not listed: ${missing.join(', ')}`,
      });
    }
    const helpFile = join(paths.doctor, 'logseq-cli-help.txt');
    await writeFile(helpFile, helpParts.join('\n\n'), { mode: 0o600 });
    output(`      saved CLI help to ${helpFile}`);

    const graphLabel = config.graph === null ? "the CLI's current graph" : `graph "${config.graph}"`;
    const saveSample = async (name: string, file: string, requestOptions: Parameters<LogseqCli['run']>[0]): Promise<CliResult> => {
      const cliResult = await cli.run(requestOptions);
      const samplePath = join(paths.doctor, file);
      await writeFile(samplePath, cliResult.stdout || cliResult.stderr, { mode: 0o600 });
      const reason = (cliResult.stderr.trim() || cliResult.stdout.trim()).split('\n')[0]?.slice(0, 200) ?? '';
      recordCheck({
        name,
        ok: cliResult.ok,
        // A missing sample page is not a health problem, so this never fails doctor.
        warnOnly: true,
        detail: cliResult.ok
          ? `${samplePath} from ${graphLabel} (contains note text: share only if harmless)`
          : `exit ${cliResult.exitCode} on ${graphLabel}: ${reason} (output saved to ${samplePath})`,
      });
      return cliResult;
    };
    if (options.samplePage !== undefined) {
      const graph = config.graph;
      await saveSample('sample show', 'sample-show.json', { command: ['show'], graph, options: { page: options.samplePage, level: 2 } });
      // `show` doesn't include user properties, so also pull the raw block entities. Step 1b reads
      // tags and properties this way for the privacy filter. The title goes in --inputs, never into the query text.
      const blocks = await saveSample('sample query blocks', 'sample-query-blocks.json', {
        command: ['query'],
        graph,
        options: { query: SAMPLE_BLOCKS_QUERY, inputs: `[${ednString(options.samplePage)}]` },
      });
      await saveSample('sample query properties', 'sample-query-properties.json', { command: ['query'], graph, options: { query: SAMPLE_PROPERTIES_QUERY } });
      const ids = userPropertyRefIds(blocks.json).slice(0, 200);
      if (ids.length > 0) {
        await saveSample('sample query values', 'sample-query-values.json', {
          command: ['query'],
          graph,
          options: { query: SAMPLE_VALUES_QUERY, inputs: `[[${ids.join(' ')}]]` },
        });
      }
    }
    if (options.sampleSearch !== undefined) {
      await saveSample('sample search', 'sample-search.json', { command: ['search', 'block'], graph: config.graph, options: { content: options.sampleSearch } });
    }
  }

  // claude CLI
  const claudeOk = await isExecutable(config.claudeBin);
  recordCheck({ name: 'claude binary', ok: claudeOk, detail: config.claudeBin });
  if (claudeOk) {
    const versionResult = await runCommand(config.claudeBin, ['--version']);
    recordCheck({ name: 'claude --version', ok: versionResult.ok, detail: (versionResult.out || versionResult.err).trim() });
    const helpResult = await runCommand(config.claudeBin, ['--help']);
    const listed = flagsIn(helpResult.out);
    const missing = CLAUDE_FLAGS_NEEDED.filter((requiredFlag) => !listed.has(requiredFlag));
    recordCheck({ name: 'claude flags', ok: helpResult.ok && missing.length === 0, detail: missing.length === 0 ? 'all needed flags listed' : `not listed: ${missing.join(', ')}` });
  }

  // Codex (the local ChatGPT login, not an API key): the ChatGPT extension's copy or the standalone
  // CLI, whichever the panel's Engine dialog picked, found the same way a turn finds it.
  const codexSettings = new Settings({ file: paths.settings, graph: config.graph, fallback: () => ({ writes: false, edits: false, deletes: false }) });
  const codexStatus = chooseCodex(await locateCodex({ home: homedir(), pathVariable: process.env.PATH, arch: process.arch, configuredBin: config.codexBin }), await codexSettings.codexSource(), []);
  const codexBinary = codexStatus.path;
  const codexSourceLabel = codexStatus.source === 'extension' ? `ChatGPT extension${codexStatus.extension?.version ? ` ${codexStatus.extension.version}` : ''}` : 'standalone CLI';
  recordCheck({ name: 'codex binary', ok: codexBinary !== null, detail: codexBinary ? `${codexSourceLabel}: ${codexBinary}` : `no ${codexSourceLabel} found` });
  if (codexBinary !== null) {
    const versionResult = await runCommand(codexBinary, ['--version']);
    recordCheck({ name: 'codex --version', ok: versionResult.ok, detail: (versionResult.out || versionResult.err).trim().split('\n').at(-1) ?? '' });
    const helpResult = await runCommand(codexBinary, ['exec', '--help']);
    const listed = flagsIn(helpResult.out);
    const missing = CODEX_FLAGS_NEEDED.filter((requiredFlag) => !listed.has(requiredFlag));
    recordCheck({ name: 'codex flags', ok: helpResult.ok && missing.length === 0, detail: missing.length === 0 ? 'all needed flags listed' : `not listed: ${missing.join(', ')}` });
  }

  const failed = checks.filter((check) => !check.ok && !check.warnOnly).length;
  const warned = checks.filter((check) => !check.ok && check.warnOnly).length;
  output(`\n${failed === 0 ? 'doctor: OK' : `doctor: ${failed} failed`}${warned ? `, ${warned} warning(s)` : ''}`);
  return failed === 0;
}
