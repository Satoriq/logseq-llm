import { GraphDiagnostics } from './diagnostics.ts';
import { graphReadScope, retryGraphRead } from './retry.ts';
import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { createLimitedProcessEnvironment } from '../../runtime/process-environment.ts';
import { resolveCliProgram } from './windows-launcher.ts';
import type { CliProgram } from './windows-launcher.ts';
import type { CliRequest, CliResult, LogseqCliOptions } from './types.ts';
import { MS_PER_SECOND, toBytes } from '../../../../core/src/shared/units.ts';

export type { CliRequest, CliResult, CliValue, LogseqCliOptions } from './types.ts';

/**
 * The ONLY code in the bridge that runs the `logseq` CLI.
 *
 * Safety rules:
 * - execFile with an argument array, never a shell.
 * - Only allowlisted subcommands, and per-subcommand allowlisted options
 *   (mirrors cli/lib/cli_parse.ml in Logseq's source).
 * - Every option is passed as ONE argv element `--key=value`. The CLI treats
 *   `--key value` where value starts with "-" as a new option, so model text
 *   such as "--graph=Other" could otherwise inject an option. With `--key=value`
 *   everything after the first "=" is the value.
 * - No positional arguments are ever passed.
 * - Write subcommands need an explicit `allowWrite` from the write path (step 3)
 *   and a graph listed in `writeGraphs`.
 */

/** The CLI's own timeout ends this much before ours, so it can report the failure itself. */
const CLI_TIMEOUT_MARGIN_MS = MS_PER_SECOND;
const MIN_CLI_TIMEOUT_MS = MS_PER_SECOND;
const MAX_STDOUT_BYTES = toBytes({ mebibytes: 32 });
const MAX_STDERR_CHARS = 8_000;

export class CliError extends Error {}

const READ_COMMANDS: Record<string, readonly string[]> = {
  'list page': [
    'fields',
    'limit',
    'offset',
    'sort',
    'order',
    'expand',
    'include-built-in',
    'include-journal',
    'journal-only',
    'include-hidden',
    'updated-after',
    'created-after',
  ],
  'list tag': [
    'fields',
    'limit',
    'offset',
    'sort',
    'order',
    'expand',
    'include-built-in',
    'with-properties',
    'with-extends',
  ],
  'list property': [
    'fields',
    'limit',
    'offset',
    'sort',
    'order',
    'expand',
    'include-built-in',
    'with-classes',
    'with-type',
  ],
  'list task': ['fields', 'limit', 'offset', 'sort', 'order', 'status', 'priority', 'content'],
  'list node': ['fields', 'limit', 'offset', 'sort', 'order', 'tags', 'properties'],
  'search block': ['content', 'include-hidden'],
  'search page': ['content', 'include-hidden'],
  'search property': ['content', 'include-hidden'],
  'search tag': ['content', 'include-hidden'],
  show: ['id', 'uuid', 'page', 'page-hierarchy', 'linked-references', 'ref-id-footer', 'level'],
  query: ['query', 'name', 'inputs'],
  'query list': [],
};

const WRITE_COMMANDS: Record<string, readonly string[]> = {
  'upsert block': [
    'id',
    'uuid',
    'target-id',
    'target-uuid',
    'target-page',
    'pos',
    'content',
    'blocks',
    'blocks-file',
    'dry-run',
    'update-tags',
    'update-properties',
    'remove-tags',
    'remove-properties',
  ],
  'upsert page': ['id', 'page', 'update-tags', 'update-properties', 'remove-tags', 'remove-properties'],
  'upsert task': [
    'id',
    'uuid',
    'page',
    'content',
    'target-id',
    'target-uuid',
    'target-page',
    'pos',
    'status',
    'priority',
    'scheduled',
    'deadline',
    'no-status',
    'no-priority',
    'no-scheduled',
    'no-deadline',
  ],
  'upsert tag': ['id', 'name', 'add-properties', 'remove-properties'],
  'upsert property': ['id', 'name', 'type', 'cardinality', 'hide', 'public'],
  'remove block': ['id', 'uuid'],
  // Deliberately no --force: page removal goes to Logseq's recycle bin.
  'remove page': ['id'],
};

/** Read-only commands `doctor` may run. Never graph/server/sync/login/agent/skill install. */
const DOCTOR_COMMANDS = new Set(['--version', 'graph list', 'server list', 'server list --output=json']);

const OPTION_KEY_RE = /^[a-z][a-z0-9-]{0,40}$/;
const MAX_VALUE_LENGTH = 200_000;

export function isWriteCommand(command: readonly string[]): boolean {
  return Object.hasOwn(WRITE_COMMANDS, command.join(' '));
}

function allowedOptions(command: readonly string[]): readonly string[] | null {
  const key = command.join(' ');
  if (Object.hasOwn(READ_COMMANDS, key)) return READ_COMMANDS[key] ?? null;
  if (Object.hasOwn(WRITE_COMMANDS, key)) return WRITE_COMMANDS[key] ?? null;

  return null;
}

function checkValue(key: string, value: string): void {
  if (value.length > MAX_VALUE_LENGTH) throw new CliError(`option --${key} is too long`);
  if (value.includes('\0')) throw new CliError(`option --${key} contains a NUL byte`);
}

function requireApprovedWrite(request: CliRequest, writeGraphs: readonly string[]): void {
  if (request.allowWrite !== true) throw new CliError('write commands need an approved write');

  if (request.graph === null || !writeGraphs.includes(request.graph)) {
    throw new CliError(`graph ${JSON.stringify(request.graph)} is not in writeGraphs`);
  }
}

function optionArguments({ command, options }: CliRequest, allowedKeys: readonly string[]): string[] {
  const optionList: string[] = [];

  for (const [key, value] of Object.entries(options ?? {})) {
    if (value === undefined) continue;

    if (!OPTION_KEY_RE.test(key) || !allowedKeys.includes(key)) {
      throw new CliError(`option --${key} is not allowed for logseq ${command.join(' ')}`);
    }

    const text = String(value);
    checkValue(key, text);
    optionList.push(`--${key}=${text}`);
  }

  return optionList;
}

/**
 * Builds the argv for a request. Exported for tests.
 * Global options come first, then the subcommand, then its options, all as --key=value.
 */
export function buildArgv(request: CliRequest, writeGraphs: readonly string[]): string[] {
  const { command, graph } = request;
  const allowedKeys = allowedOptions(command);
  if (!allowedKeys) throw new CliError(`logseq ${command.join(' ')} is not an allowed command`);
  if (isWriteCommand(command)) requireApprovedWrite(request, writeGraphs);
  if (graph !== null) checkValue('graph', graph);

  return [
    ...command,
    ...(graph === null ? [] : [`--graph=${graph}`]),
    '--output=json',
    ...optionArguments(request, allowedKeys),
  ];
}

const LOGSEQ_CLI_PROCESS_ENVIRONMENT_KEYS = ['HOME', 'PATH', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TMPDIR'] as const;

/** Small semaphore so the CLI (an Electron-as-Node process) never runs many copies at once. */
class Limiter {
  #max: number;
  #running = 0;
  #queue: (() => void)[] = [];

  constructor(max: number) {
    this.#max = Math.max(1, max);
  }

  async run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.#running >= this.#max) {
      await new Promise<void>((resolve) => this.#queue.push(resolve));
    }

    this.#running += 1;

    try {
      return await operation();
    } finally {
      this.#running -= 1;
      this.#queue.shift()?.();
    }
  }
}

export class LogseqCli {
  readonly bin: string;
  #writeGraphs: readonly string[];
  readonly #diagnostics = new GraphDiagnostics();
  #timeoutMs: number;
  #limiter: Limiter;
  readonly #limits: LogseqCliOptions['limits'];

  constructor(options: LogseqCliOptions) {
    if (!isAbsolute(options.bin)) throw new CliError('logseqBin must be an absolute path');

    this.bin = options.bin;
    this.#writeGraphs = options.writeGraphs;
    this.#timeoutMs = options.timeoutMs;
    this.#limits = options.limits;
    this.#limiter = new Limiter(options.concurrency);
  }

  run(request: CliRequest): Promise<CliResult> {
    const commandArguments = buildArgv(request, this.#writeGraphs);
    return this.#runChecked(request, commandArguments);
  }

  async #runChecked(request: CliRequest, commandArguments: string[]): Promise<CliResult> {
    const limits = graphReadScope.getStore()?.limits ?? (await this.#limits?.());
    // The CLI's own --timeout-ms goes first, a little shorter than our kill timer.
    const timeoutMs =
      request.timeoutMs ?? (limits?.graphWaitSeconds ? limits.graphWaitSeconds * MS_PER_SECOND : this.#timeoutMs);
    commandArguments.splice(
      request.command.length,
      0,
      `--timeout-ms=${Math.max(MIN_CLI_TIMEOUT_MS, timeoutMs - CLI_TIMEOUT_MARGIN_MS)}`,
    );
    const operation = request.command.join(' ');
    let attempt = 0;
    const run = () => this.#limiter.run(() => this.#exec(commandArguments, timeoutMs, operation, ++attempt));
    return isWriteCommand(request.command) ? run() : retryGraphRead(run, limits?.retryAttempts ?? 0);
  }

  /** `logseq server list` as JSON: which process serves each graph. */
  serverList(): Promise<CliResult> {
    return this.#limiter.run(() => this.#exec(['server', 'list', '--output=json'], this.#timeoutMs, 'server list'));
  }

  /** For `doctor` only: a few fixed read-only commands and `--help` of allowed commands. */
  runDiagnostic(commandArguments: readonly string[]): Promise<CliResult> {
    const joined = commandArguments.join(' ');
    const isHelp =
      commandArguments.length >= 2 &&
      commandArguments[commandArguments.length - 1] === '--help' &&
      allowedOptions(commandArguments.slice(0, -1)) !== null;
    const isTopHelp = joined === '--help';

    if (!DOCTOR_COMMANDS.has(joined) && !isHelp && !isTopHelp) {
      throw new CliError(`diagnostic command not allowed: ${joined}`);
    }

    return this.#limiter.run(() =>
      this.#exec(
        [...commandArguments],
        this.#timeoutMs,
        joined === 'graph list' ? joined : joined.startsWith('server list') ? 'server list' : 'diagnostic',
      ),
    );
  }

  async #exec(commandArguments: string[], timeoutMs: number, operation: string, attempt = 1): Promise<CliResult> {
    const started = Date.now();
    let result: CliResult | undefined;
    try {
      const program = await resolveCliProgram(this.bin);
      if (!program)
        throw new CliError(`${this.bin} is not the command Logseq installs. Open Logseq once to repair it.`);

      result = await this.#execProgram(program, commandArguments, timeoutMs);
      return result;
    } finally {
      this.#diagnostics.record(operation, result, timeoutMs, attempt, Date.now() - started);
    }
  }

  #execProgram(program: CliProgram, commandArguments: string[], timeoutMs: number): Promise<CliResult> {
    const started = Date.now();
    return new Promise((resolve) => {
      execFile(
        program.file,
        [...program.fixedArguments, ...commandArguments],
        {
          // Plugin builds replace the running Bridge's working directory.
          cwd: homedir(),
          shell: false,
          windowsHide: true,
          timeout: timeoutMs,
          maxBuffer: MAX_STDOUT_BYTES,
          env: createLimitedProcessEnvironment(LOGSEQ_CLI_PROCESS_ENVIRONMENT_KEYS, program.environment),
          encoding: 'utf8',
        },
        (error, stdout, processStderr) => {
          const failureCode = typeof error?.code === 'number' ? error.code : -1;
          const exitCode = error ? failureCode : 0;
          let stderr = processStderr;

          if (error && typeof error.code !== 'number') {
            // Spawn failure (e.g. ENOENT) or killed by the timeout.
            stderr = `${error.killed ? `timed out after ${timeoutMs} ms` : error.message}\n${stderr}`;
          }

          let parsedJson: unknown = null;
          const trimmed = stdout.trim();

          if (trimmed !== '') {
            try {
              parsedJson = JSON.parse(trimmed);
            } catch {
              parsedJson = null;
            }
          }

          resolve({
            ...(error && typeof error.code !== 'number'
              ? {
                  processError:
                    error.code === 'ENOENT' ||
                    error.code === 'EACCES' ||
                    error.code === 'EPERM' ||
                    error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
                      ? error.code
                      : 'process-error',
                }
              : {}),
            ok: exitCode === 0,
            exitCode,
            json: parsedJson,
            stdout,
            stderr: stderr.slice(0, MAX_STDERR_CHARS),
            durationMs: Date.now() - started,
          });
        },
      );
    });
  }
}
