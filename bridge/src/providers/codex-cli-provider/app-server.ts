import { access, mkdir, mkdtemp, rm, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readRecord, readText } from '../../../../core/src/shared/field-readers.ts';
import { CliTurnProcess } from '../cli-turn-process.ts';
import type { CliTurnOptions } from '../cli-turn-process.ts';
import { isSessionId } from '../provider-utils.ts';
import { appServerArgs } from './codex-process.ts';
import type { CodexArgsOptions, CodexEvent } from './types.ts';

// app-server lacks exec's --ignore-user-config. Expose only the existing file login
// and session directory, never config.toml, skills, rules or installed plugins.
export async function isolatedHome(runDir: string, env: NodeJS.ProcessEnv) {
  const source = env.CODEX_HOME ?? join(homedir(), '.codex');

  try {
    await access(join(source, 'auth.json'));
  } catch {
    return null;
  }

  const home = await mkdtemp(join(runDir, 'codex-'));

  try {
    await mkdir(join(source, 'sessions'), { recursive: true, mode: 0o700 });

    for (const name of ['auth.json', 'sessions']) {
      await symlink(join(source, name), join(home, name), name === 'sessions' ? 'dir' : 'file');
    }

    return home;
  } catch {
    await rm(home, { recursive: true, force: true });
    return null;
  }
}

type Emit = (event: CodexEvent) => void;
type Fields = Record<string, unknown>;
const CAMEL_CASE = /[A-Z]/gu;
const MISSING_THREAD = /no rollout found|thread not found/i;
const TURN_REQUEST = 3;
const RUNNING = TURN_REQUEST + 1;
const initialize = {
  id: 1,
  method: 'initialize',
  params: { clientInfo: { name: 'logseq_ai', version: '1' }, capabilities: { experimentalApi: true } },
};
const items = new Map([
  ['agentMessage', 'agent_message'],
  ['reasoning', 'reasoning'],
  ['plan', 'todo_list'],
  ['functionCallOutput', 'function_call_output'],
  ['webSearch', 'web_search'],
  ['mcpToolCall', 'mcp_tool_call'],
  ['imageGeneration', 'image_generation'],
  ['subAgentActivity', 'sub_agent_activity'],
  ['collabAgentToolCall', 'collab_tool_call'],
]);

export class AppServerTurn extends CliTurnProcess {
  readonly #args: CodexArgsOptions;
  readonly #prompt: string;
  readonly #cwd: string;
  #thread: string | undefined;
  #turn: string | undefined;
  #expected = 1;
  #text = new Map<string, string>();
  #usage: Record<string, unknown> | undefined;
  resumeFailed = false;
  #nextId = RUNNING;
  #pending = new Map<number, (ok: boolean) => void>();
  async steer(text: string): Promise<boolean> {
    if (!this.#thread || !this.#turn || this.#expected !== RUNNING || this.failure !== null || this.#pending.size) {
      return false;
    }

    const id = this.#nextId++;
    return new Promise((resolve) => {
      this.#pending.set(id, resolve);
      this.send({
        id,
        method: 'turn/steer',
        params: {
          threadId: this.#thread,
          expectedTurnId: this.#turn,
          input: [{ type: 'text', text, text_elements: [] }],
        },
      });
    });
  }
  constructor(options: Omit<CliTurnOptions, 'commandArguments'>, args: CodexArgsOptions) {
    super({
      ...options,
      commandArguments: appServerArgs(args),
      duplex: true,
      input: `${JSON.stringify(initialize)}\n`,
    });
    this.#args = args;
    this.#prompt = options.input;
    this.#cwd = options.cwd;
  }
  override get errorTail() {
    return this.resumeFailed ? ': thread/resume failed' : '';
  }
  override run(emit: (event: CodexEvent) => void) {
    return super
      .run(
        (raw) => {
          if (this.failure !== null || this.#expected === -1) return;

          const msg = readRecord(raw);

          this.#receive(msg, emit);
        },
        () => this.stop('Invalid Codex App Server response'),
      )
      .finally(() => {
        for (const resolve of this.#pending.values()) resolve(false);
        this.#pending.clear();
      });
  }

  #receive(msg: Fields, emit: Emit) {
    if (msg.method === undefined && typeof msg.id === 'number' && this.#pending.has(msg.id)) {
      this.#pending.get(msg.id)?.(!msg.error && readRecord(msg.result).turnId === this.#turn);
      this.#pending.delete(msg.id);
      return;
    }

    if (msg.method === undefined) return this.#response(msg, emit);

    if (msg.id !== undefined) {
      // Never approve a server-initiated action. Graph approvals stay in the Bridge.
      this.send({ id: msg.id, error: { code: -32601, message: 'Unsupported request' } });
      return;
    }

    const p = readRecord(msg.params);
    if (!this.#thread || p.threadId !== this.#thread) return;

    this.#notification(msg.method, p, emit);
  }
  #notification(method: unknown, p: Fields, emit: Emit) {
    if (p.turnId && p.turnId !== this.#turn) return;

    if (method === 'item/started' || method === 'item/completed') return this.#item(method, readRecord(p.item), emit);
    if (method === 'item/agentMessage/delta') return this.#delta(p, emit);
    if (method === 'turn/completed') return this.#complete(readRecord(p.turn), emit);
    if (method === 'error' && !p.willRetry) this.stop('Codex reported a turn error');

    if (method === 'thread/tokenUsage/updated') {
      const t = readRecord(readRecord(p.tokenUsage).total);
      this.#usage = {
        input_tokens: t.inputTokens,
        cached_input_tokens: t.cachedInputTokens,
        output_tokens: t.outputTokens,
        reasoning_output_tokens: t.reasoningOutputTokens,
      };
    }
  }
  #delta(p: Fields, emit: Emit) {
    const id = readText(p.itemId),
      delta = readText(p.delta);
    if (!id || delta === undefined) return this.stop('Invalid Codex text delta');

    const text = (this.#text.get(id) ?? '') + delta;
    this.#text.set(id, text);
    emit({ type: 'item.updated', item: { type: 'agent_message', id, text } });
  }
  #item(method: string, item: Fields, emit: Emit) {
    if (item.type === 'userMessage') return;

    if (item.type === 'contextCompaction') {
      emit({ type: 'item.completed', item: { type: 'tool_call', id: item.id, tool: 'new_context' } });
      return;
    }

    const type = items.get(String(item.type));
    if (!type) return this.stop('Codex emitted an unsupported action');

    if (type === 'mcp_tool_call' && !this.#allowed(item)) {
      return this.stop('Unapproved Codex MCP call');
    }

    if (type === 'agent_message' && method === 'item/started') return;

    const tool = type === 'collab_tool_call' ? normalizeTool(item.tool) : item.tool;

    emit({
      type: method === 'item/started' ? 'item.started' : 'item.completed',
      item: { ...item, type, tool },
    });
  }
  #allowed(item: Fields) {
    return item.server === 'lsq' && typeof item.tool === 'string' && this.#args.allowedTools.includes(item.tool);
  }
  #complete(turn: Fields, emit: Emit) {
    if (!this.#turn || turn.id !== this.#turn || turn.status !== 'completed') {
      return this.stop('Codex could not finish this turn');
    }

    this.#expected = -1;
    emit({ type: 'turn.completed', usage: this.#usage });
    this.finish();
  }
  #response(msg: Record<string, unknown>, emit: (event: CodexEvent) => void) {
    if (msg.id !== this.#expected || !msg.result) return this.#failed(msg);

    const result = readRecord(msg.result);
    const id = ++this.#expected;
    if (msg.id === 1) {
      this.send({ method: 'initialized' });
      const threadId = this.#args.resumeSessionId;
      this.send({
        id,
        method: threadId ? 'thread/resume' : 'thread/start',
        params: {
          threadId,
          cwd: this.#cwd,
          permissions: 'logseq',
          approvalPolicy: 'never',
          model: this.#args.model === 'default' ? undefined : this.#args.model,
        },
      });
    } else if (msg.id === 2) {
      this.#startTurn(result, id, emit);
    } else if (msg.id === TURN_REQUEST) {
      this.#turn = readText(readRecord(result.turn).id);
      if (!this.#turn) this.stop('Missing Codex turn ID');
    } else this.stop('Unexpected Codex response');
  }

  #failed(msg: Fields) {
    this.resumeFailed =
      msg.id === 2 &&
      this.#expected === 2 &&
      !!this.#args.resumeSessionId &&
      MISSING_THREAD.test(String(readRecord(msg.error).message));

    if (this.resumeFailed) {
      this.finish();
      return;
    }

    return this.stop(`Codex App Server request failed at step ${this.#expected}`);
  }

  #startTurn(result: Fields, id: number, emit: Emit) {
    const thread = readText(readRecord(result.thread).id);

    if (
      !isSessionId(thread) ||
      (this.#args.resumeSessionId && thread !== this.#args.resumeSessionId) ||
      result.approvalPolicy !== 'never' ||
      !verifiedProfile(result)
    ) {
      return this.stop('Codex could not verify the Logseq privacy profile');
    }

    this.#thread = thread;
    emit({ type: 'thread.started', thread_id: thread });
    this.send({
      id,
      method: 'turn/start',
      params: {
        threadId: thread,
        input: [
          ...(this.#args.imagePaths ?? []).map((path) => ({ type: 'localImage', path })),
          { type: 'text', text: this.#prompt, text_elements: [] },
        ],
      },
    });
  }
}

function verifiedProfile(result: Fields) {
  const sandbox = readRecord(result.sandbox);

  return (
    readRecord(result.activePermissionProfile).id === 'logseq' &&
    sandbox.type === 'readOnly' &&
    sandbox.networkAccess === false &&
    Array.isArray(result.instructionSources) &&
    result.instructionSources.length === 0
  );
}

function normalizeTool(value: unknown) {
  return readText(value)?.replace(CAMEL_CASE, (letter) => `_${letter.toLowerCase()}`);
}
