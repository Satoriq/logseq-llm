import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { log } from '../observability/bridge-logger/index.ts';
import { KILL_GRACE_MS, STDERR_TAIL_LINES } from './provider-constants.ts';

export type CliTurnOptions = {
  /** How messages name the program. */
  name: string;
  binaryPath: string;
  commandArguments: string[];
  cwd: string;
  environment: NodeJS.ProcessEnv;
  /** The prompt, on stdin, so it never shows up in `ps`. */
  input: string;
  duplex?: boolean;
  signal: AbortSignal;
  maxStderrCharacters: number;
};

/** One run of a model CLI that answers with a JSON event per line. No shell, and a stop that always works. */
export class CliTurnProcess {
  readonly #options: CliTurnOptions;
  readonly #process: ChildProcessWithoutNullStreams;
  readonly #exit: Promise<number | null>;
  #failure: string | null = null;
  #standardError = '';

  constructor(options: CliTurnOptions) {
    this.#options = options;
    const { name, maxStderrCharacters } = options;
    this.#process = spawn(options.binaryPath, options.commandArguments, {
      cwd: options.cwd,
      env: options.environment,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    });
    this.#exit = new Promise((resolve) => {
      this.#process.on('error', (error) => {
        this.#failure ??= `could not start ${name}: ${error.message}`;
        resolve(null);
      });
      this.#process.on('close', (exitCode) => resolve(exitCode));
    });
    this.#process.stderr.setEncoding('utf8');
    this.#process.stderr.on('data', (chunk: string) => {
      if (this.#standardError.length < maxStderrCharacters) this.#standardError += chunk;
    });
  }

  /** Why the turn can't count as answered, or null while nothing went wrong. The first reason stays. */
  get failure(): string | null {
    return this.#failure;
  }

  fail(reason: string): void {
    this.#failure ??= reason;
  }

  /** Stops the program because of what it did. */
  stop(reason: string): void {
    this.fail(reason);
    this.#kill();
  }

  #kill(): void {
    if (this.#process.exitCode !== null || this.#process.killed) return;

    this.#process.kill('SIGTERM');
    setTimeout(() => {
      if (this.#process.exitCode === null) this.#process.kill('SIGKILL');
    }, KILL_GRACE_MS).unref();
  }

  send(message: unknown): void {
    this.#process.stdin.write(`${JSON.stringify(message)}\n`);
  }

  finish(): void {
    this.#process.stdin.end();
    setTimeout(() => this.#kill(), KILL_GRACE_MS).unref();
  }

  /** Sends the prompt and passes on every event until the program ends. Returns its exit code. */
  async run(onEvent: (event: unknown) => void, onInvalidJson?: () => void): Promise<number | null> {
    const { name, input, signal } = this.#options;
    const abortHandler = (): void => this.#kill();
    signal.addEventListener('abort', abortHandler, { once: true });
    this.#process.stdin.on('error', () => undefined);
    if (signal.aborted) this.#kill();
    else if (this.#options.duplex) this.#process.stdin.write(input);
    else this.#process.stdin.end(input);

    createInterface({ input: this.#process.stdout }).on('line', (line) => {
      if (line.trim() === '') return;

      let event: unknown;

      try {
        event = JSON.parse(line);
      } catch {
        // Never the line itself: it can hold note text.
        onInvalidJson?.();
        return;
      }

      try {
        onEvent(event);
      } catch {
        log.error(name === 'codex' ? 'Codex event handler failed' : 'Claude event handler failed');
        this.stop('Bridge could not process a provider event');
      }
    });

    const exitCode = await this.#exit;
    signal.removeEventListener('abort', abortHandler);
    return exitCode;
  }

  /** The last lines of stderr, which say why a CLI ended early, ready to follow a message. */
  get errorTail(): string {
    const lines = this.#standardError.trim().split('\n').filter(Boolean).slice(-STDERR_TAIL_LINES);
    return lines.length > 0 ? `: ${lines.join(' ')}` : '';
  }
}
