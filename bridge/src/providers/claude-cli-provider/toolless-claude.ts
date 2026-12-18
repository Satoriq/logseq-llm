import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFiniteNumber, readList, readRecord, readText } from '../../../../core/src/shared/field-readers.ts';
import { createLimitedProcessEnvironment } from '../../runtime/process-environment.ts';
import type { CompactRequest, CompactResult, ConsultRequest } from '../provider-types.ts';
import { claudeCompactArgs, COMPACT_INPUT, consultArgs } from './claude-arguments.ts';
import type { ClaudeEvent } from './types.ts';

const MAX_RESULT_ERROR_CHARS = 200;

const CLAUDE_PROCESS_ENVIRONMENT_KEYS = [
  'HOME',
  'PATH',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'TERM',
] as const;

export function createClaudeProcessEnvironment(): NodeJS.ProcessEnv {
  // No ANTHROPIC_API_KEY or other secrets: claude must use the Pro login from the Keychain.
  return createLimitedProcessEnvironment(CLAUDE_PROCESS_ENVIRONMENT_KEYS, { DISABLE_AUTOUPDATER: '1' });
}

export type ClaudeProgram = { bin: string; cwd: string; restricted: boolean };

type ToollessRun = {
  commandArguments: string[];
  input: string;
  signal: AbortSignal | undefined;
};

/** One claude run that must have no tools at all, and what it said. */
class ToollessClaude {
  readonly #process: ChildProcess;
  readonly #lines: AsyncIterable<string>;
  readonly #signal: AbortSignal | undefined;
  readonly #abort = (): void => this.#stop('cancelled');
  readonly #closed: Promise<void>;
  #failure: string | null = null;

  constructor({ bin, cwd }: ClaudeProgram, { commandArguments, input, signal }: ToollessRun) {
    const claude = spawn(bin, commandArguments, {
      cwd,
      env: createClaudeProcessEnvironment(),
      stdio: ['pipe', 'pipe', 'ignore'],
      shell: false,
      windowsHide: true,
    });
    this.#process = claude;
    this.#signal = signal;
    this.#lines = createInterface({ input: claude.stdout });
    this.#closed = new Promise((resolve) => {
      claude.on('close', () => resolve());
      claude.on('error', (error) => {
        this.#stop(`could not start claude: ${error.message}`);
        resolve();
      });
    });
    claude.stdin.on('error', () => undefined);
    claude.stdin.end(input);
    signal?.addEventListener('abort', this.#abort, { once: true });
    if (signal?.aborted) this.#abort();
  }

  #stop(reason: string): void {
    this.#failure ??= reason;
    if (this.#process.exitCode === null && !this.#process.killed) this.#process.kill('SIGTERM');
  }

  /** Every event until claude ends. Fails when it could not run, was cancelled, or started with tools. */
  async events(): Promise<ClaudeEvent[]> {
    const events: ClaudeEvent[] = [];

    try {
      for await (const line of this.#lines) {
        const event = parseEvent(line);
        if (event) events.push(event);

        // Defense in depth, as in a turn: this run must have no tools at all.
        if (event?.subtype === 'init' && readList(event.tools).length > 0) {
          this.#stop('claude started with tools, so it was stopped');
        }
      }

      await this.#closed;
    } finally {
      this.#signal?.removeEventListener('abort', this.#abort);
    }

    if (this.#failure !== null) throw new Error(this.#failure);

    return events;
  }
}

function parseEvent(line: string): ClaudeEvent | null {
  try {
    return readRecord(JSON.parse(line));
  } catch {
    return null;
  }
}

/** One question and its answer: no chat, no notes, no tools and no session kept. */
export async function consultClaude(
  program: ClaudeProgram,
  { model, question, signal }: ConsultRequest,
): Promise<string> {
  const run = new ToollessClaude(program, {
    commandArguments: consultArgs({ model, restricted: program.restricted }),
    input: question,
    signal,
  });
  const resultEvent = (await run.events()).findLast((event) => event.type === 'result');
  const answer = readText(resultEvent?.result);
  const isSuccess = resultEvent?.is_error !== true && resultEvent?.subtype === 'success';

  if (!isSuccess || answer === undefined) {
    throw new Error(`claude: ${answer === undefined || answer === '' ? 'no answer' : answer}`);
  }

  return answer;
}

/** Runs the fixed "/compact" in a chat's session, and returns the sizes claude reports. */
export async function compactClaudeSession(
  program: ClaudeProgram,
  sessionId: string,
  { model, signal }: Pick<CompactRequest, 'model' | 'signal'>,
): Promise<CompactResult> {
  const run = new ToollessClaude(program, {
    commandArguments: claudeCompactArgs({ sessionId, model, restricted: program.restricted }),
    input: COMPACT_INPUT,
    signal,
  });
  const events = await run.events();
  const boundary = events.findLast((event) => event.type === 'system' && event.subtype === 'compact_boundary');

  if (!boundary) {
    const said = readText(events.findLast((event) => event.type === 'result')?.result)?.trim();
    const reason = said ? said.slice(0, MAX_RESULT_ERROR_CHARS) : 'no answer';
    throw new Error(`claude did not compress the chat: ${reason}`);
  }

  const sizes = readRecord(boundary.compact_metadata);
  const preTokens = tokenCount(sizes.pre_tokens);
  const postTokens = tokenCount(sizes.post_tokens);
  return { ...(preTokens !== undefined ? { preTokens } : {}), ...(postTokens !== undefined ? { postTokens } : {}) };
}

function tokenCount(value: unknown): number | undefined {
  const count = readFiniteNumber(value);
  return count !== undefined && count >= 0 ? count : undefined;
}
